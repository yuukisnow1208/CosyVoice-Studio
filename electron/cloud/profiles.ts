// Per-model AI-polish profiles.
//
// Shared by the main process (prompt + parser), the renderer (accept/undo,
// preview, UI labels) and the tests. A profile is the single place that decides
// which prompt vocabulary a model understands, whether an instruction field can
// carry meaning, what the two polish knobs are called and how suggestions map
// back into the composer.
import type { TtsEngineId } from './contract';

export type LocalPolishEngine = 'cosyvoice' | 'index25' | 'gsv5' | 'voxcpm';
export type PolishProfileId = LocalPolishEngine | 'volc' | 'ali' | 'minimax';
export type PolishInstructionKind = 'custom' | 'style' | 'volc' | 'ali' | 'none';
export type PolishDensityKind = 'markup' | 'pause' | 'none';
export type PolishPreserveLabel = 'markup' | 'punctuation';

export interface PolishProfile {
  id: PolishProfileId;
  /** short model name shown in the polish panel */
  short: string;
  target: TtsEngineId;
  /** local provider id; '' for cloud engines */
  localEngine: LocalPolishEngine | '';
  /** true only for CosyVoice3, the one engine with a safe inline markup vocabulary */
  markup: boolean;
  /** where a suggested instruction is written; none = the engine has no instruction */
  instruction: PolishInstructionKind;
  /** true only for CosyVoice3 tone chips */
  chips: boolean;
  /** what the density knob controls; none hides it */
  density: PolishDensityKind;
  /** label for the preserve-words switch */
  preserveLabel: PolishPreserveLabel;
}

const LOCAL_POLISH_ENGINES: LocalPolishEngine[] = ['cosyvoice', 'index25', 'gsv5', 'voxcpm'];

export function normalizeLocalPolishEngine(value: unknown): LocalPolishEngine {
  const v = String(value ?? '').trim().toLowerCase();
  return (LOCAL_POLISH_ENGINES as string[]).includes(v) ? (v as LocalPolishEngine) : 'cosyvoice';
}

const VOXCPM_MODES = ['clone', 'design', 'ultimate', 'basic'];

export function normalizeVoxcpmMode(value: unknown): string {
  const v = String(value ?? '').trim().toLowerCase();
  return VOXCPM_MODES.includes(v) ? v : 'clone';
}

/** VoxCPM2 only reads the natural-language style in clone and design modes. */
export function voxcpmStyleAllowed(mode: unknown): boolean {
  const m = normalizeVoxcpmMode(mode);
  return m === 'clone' || m === 'design';
}

export const POLISH_PROFILES: Record<PolishProfileId, PolishProfile> = {
  cosyvoice: {
    id: 'cosyvoice', short: 'CosyVoice3', target: 'local', localEngine: 'cosyvoice',
    markup: true, instruction: 'custom', chips: true, density: 'markup', preserveLabel: 'markup',
  },
  index25: {
    id: 'index25', short: 'IndexTTS-2.5', target: 'local', localEngine: 'index25',
    markup: false, instruction: 'none', chips: false, density: 'pause', preserveLabel: 'punctuation',
  },
  gsv5: {
    id: 'gsv5', short: 'GPT-SoVITS V5', target: 'local', localEngine: 'gsv5',
    markup: false, instruction: 'none', chips: false, density: 'pause', preserveLabel: 'punctuation',
  },
  voxcpm: {
    id: 'voxcpm', short: 'VoxCPM2', target: 'local', localEngine: 'voxcpm',
    markup: false, instruction: 'style', chips: false, density: 'pause', preserveLabel: 'punctuation',
  },
  volc: {
    id: 'volc', short: '火山', target: 'volc', localEngine: '',
    markup: true, instruction: 'volc', chips: false, density: 'markup', preserveLabel: 'markup',
  },
  ali: {
    id: 'ali', short: '百炼', target: 'ali', localEngine: '',
    markup: true, instruction: 'ali', chips: false, density: 'markup', preserveLabel: 'markup',
  },
  minimax: {
    id: 'minimax', short: 'MiniMax', target: 'minimax', localEngine: '',
    markup: false, instruction: 'none', chips: false, density: 'none', preserveLabel: 'punctuation',
  },
};

export function polishProfileId(target: TtsEngineId, localEngine?: unknown): PolishProfileId {
  if (target === 'local') return normalizeLocalPolishEngine(localEngine);
  if (target === 'volc' || target === 'ali' || target === 'minimax') return target;
  return 'cosyvoice';
}

export function getPolishProfile(target: TtsEngineId, localEngine?: unknown): PolishProfile {
  return POLISH_PROFILES[polishProfileId(target, localEngine)];
}
