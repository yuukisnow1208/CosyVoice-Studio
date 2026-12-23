import type { LocalEngineId, SynthParams, TonePreset, TonePresetParams } from './types';
import { INSTRUCT_CHIPS } from './types';
import {
  DEFAULT_LOCAL_PROVIDER_ID, LOCAL_PROVIDER_IDS, providerParamDefaults, providerSummaryChips,
  sanitizeProviderParams,
} from './providers';

export type ExpressionKind = 'tone' | 'emotion' | 'style' | 'reference';

export interface ExpressionMeta {
  kind: ExpressionKind;
  title: string;
  editorTitle: string;
  action: string;
  presetLabel: string;
  empty: string;
  saveHint: string;
  fields: string[];
}

const EXPRESSION_META: Record<string, ExpressionMeta> = {
  cosyvoice: {
    kind: 'tone',
    title: '语气',
    editorTitle: '语气调音',
    action: '调整语气',
    presetLabel: '语气预设',
    empty: '默认语气 · 未添加指令',
    saveHint: '保存当前语气与参数',
    fields: [],
  },
  index25: {
    kind: 'emotion',
    title: '情感',
    editorTitle: '情感调音',
    action: '调整情感',
    presetLabel: '情感预设',
    empty: '无情感引导',
    saveHint: '保存当前情感与参数',
    fields: ['emoAlpha', 'emoVector', 'emoAudio', 'emoText'],
  },
  voxcpm: {
    kind: 'style',
    title: '风格',
    editorTitle: '风格调音',
    action: '调整风格',
    presetLabel: '风格预设',
    empty: '默认风格 · 未添加描述',
    saveHint: '保存当前风格与参数',
    fields: ['mode', 'style'],
  },
  gsv5: {
    kind: 'reference',
    title: '语气',
    editorTitle: '表现预设',
    action: '表现预设',
    presetLabel: '表现预设',
    empty: '语气跟随参考音频',
    saveHint: '保存当前采样与参数',
    fields: ['speed', 'sampleSteps', 'cfgRate', 'topK', 'topP', 'temperature'],
  },
};

export function expressionMeta(engine: LocalEngineId): ExpressionMeta {
  return EXPRESSION_META[engine] || {
    kind: 'reference',
    title: '表现',
    editorTitle: '表现预设',
    action: '表现预设',
    presetLabel: '表现预设',
    empty: '无可用表现控制',
    saveHint: '保存当前参数',
    fields: [],
  };
}

export function normalizePresetEngine(raw: unknown): LocalEngineId {
  return typeof raw === 'string' && LOCAL_PROVIDER_IDS.includes(raw) ? raw : DEFAULT_LOCAL_PROVIDER_ID;
}

/** What a CosyVoice preset has to match to count as "the one in use". */
export function toneSig(chips: string[], custom: string, p: TonePresetParams): string {
  return [
    [...chips].sort().join(','),
    custom.trim(),
    p.speed, p.topK, p.flowSteps, p.maxRatio, p.minRatio, p.sentMinLen, p.sentencePause,
    p.textFrontend, p.fixedSentenceSeed ?? true, p.lang,
  ].join('|');
}

export function buildExpressionInstruct(chips: string[], custom: string): string {
  const chipInstruct = INSTRUCT_CHIPS.filter((c) => chips.includes(c.label))
    .map((c) => c.instruct).join(' ');
  return [chipInstruct, custom.trim()].filter(Boolean).join(' ');
}

function externalSynthSig(engine: LocalEngineId, p: Partial<TonePresetParams>): string {
  const fixed = String(p.fixedSentenceSeed ?? true);
  if (engine === 'index25') return `${p.textFrontend ?? true}|${fixed}`;
  if (engine === 'gsv5') return `${p.speed ?? 1}|${fixed}`;
  if (engine === 'voxcpm') return `${p.sentencePause ?? 0}|${fixed}`;
  return fixed;
}

/** The only global synth fields an external engine preset is allowed to touch. */
export function externalSynthPatch(engine: LocalEngineId, p: TonePresetParams): Partial<SynthParams> {
  const fixed = p.fixedSentenceSeed ?? true;
  if (engine === 'index25') return { textFrontend: p.textFrontend, fixedSentenceSeed: fixed };
  if (engine === 'gsv5') return { speed: p.speed, fixedSentenceSeed: fixed };
  if (engine === 'voxcpm') return { sentencePause: p.sentencePause ?? 0, fixedSentenceSeed: fixed };
  return { fixedSentenceSeed: fixed };
}

export function capturePresetValues(engine: LocalEngineId, values: unknown): Record<string, any> | undefined {
  if (engine === DEFAULT_LOCAL_PROVIDER_ID) return undefined;
  return sanitizeProviderParams(engine, values ?? providerParamDefaults(engine));
}

export interface ExpressionState {
  chips: string[];
  customInstruct: string;
  synthParams: SynthParams;
  values?: Record<string, any>;
}

export function liveExpressionSignature(engine: LocalEngineId, state: ExpressionState): string {
  if (engine === DEFAULT_LOCAL_PROVIDER_ID) {
    const { seed: _seed, ...params } = state.synthParams;
    return toneSig(state.chips, state.customInstruct, params);
  }
  const values = sanitizeProviderParams(engine, state.values ?? providerParamDefaults(engine));
  return `${engine}|${JSON.stringify(values)}|${externalSynthSig(engine, state.synthParams)}`;
}

export function presetSignature(t: TonePreset): string {
  const engine = normalizePresetEngine(t.engine);
  if (engine === DEFAULT_LOCAL_PROVIDER_ID) return toneSig(t.chips, t.customInstruct, t.params);
  const values = sanitizeProviderParams(engine, t.values ?? providerParamDefaults(engine));
  return `${engine}|${JSON.stringify(values)}|${externalSynthSig(engine, t.params)}`;
}

export function expressionChips(
  engine: LocalEngineId,
  values: Record<string, any>,
  runtimeVariant?: string,
): string[] {
  if (engine === DEFAULT_LOCAL_PROVIDER_ID) return [];
  const chips = providerSummaryChips(engine, values, runtimeVariant);
  if (engine === 'voxcpm') {
    const style = String(values.style || '').trim();
    if (style) chips.push(`风格：${style.length > 18 ? `${style.slice(0, 18)}…` : style}`);
  }
  if (engine === 'gsv5') {
    const aux = Array.isArray(values.auxRefs) ? values.auxRefs.length : 0;
    if (aux) chips.push(`附加参考 ${aux}`);
    chips.push('语气跟随参考音频');
  }
  return chips;
}
