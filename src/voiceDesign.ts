import type { AliModel, CloudConfig, LocalEngineId, LocalEngineInfo, Voice } from './types';
import type { CloudVoiceRecord } from './cloud/cloudVoices';
import { isProviderUsable, supportsCapability, supportsCloudCapability } from './providers';
import { ALI_MODELS } from './cloud/catalog';

export type DesignEngineId = 'voxcpm' | 'ali' | 'minimax';

export interface DesignEngineOption {
  id: DesignEngineId;
  label: string;
}

/** Voice-design capable engines whose runtime/credentials are currently usable. */
export function designEngineOptions(
  cloud: CloudConfig | null,
  localEngines: LocalEngineInfo[],
): DesignEngineOption[] {
  const options: DesignEngineOption[] = [];
  const bridge = (typeof window !== 'undefined' ? window.studio?.cloud : undefined) as
    { aliDesign?: unknown; minimaxDesign?: unknown } | undefined;
  const voxInfo = localEngines.find((e) => e.id === 'voxcpm');
  if (supportsCapability('voxcpm', 'voice_design') && isProviderUsable('voxcpm', voxInfo)) {
    options.push({ id: 'voxcpm', label: 'VoxCPM2' });
  }
  if (supportsCloudCapability('ali', 'voice_design') && cloud?.secrets?.ali?.set && typeof bridge?.aliDesign === 'function') {
    options.push({ id: 'ali', label: '百炼' });
  }
  if (supportsCloudCapability('minimax', 'voice_design') && cloud?.secrets?.minimax?.set && typeof bridge?.minimaxDesign === 'function') {
    options.push({ id: 'minimax', label: 'MiniMax' });
  }
  return options;
}

/** Ali confirmed voice-design models only; unsupported models stay out of the UI. */
export const ALI_DESIGN_MODEL_IDS = [
  'qwen-audio-3.1-tts-plus',
  'qwen-audio-3.1-tts-flash',
] as const;

export const ALI_DESIGN_MODELS = ALI_MODELS.filter(
  (m) => (ALI_DESIGN_MODEL_IDS as readonly string[]).includes(m.id),
);

export const ALI_DESIGN_DEFAULT_MODEL: AliModel = 'qwen-audio-3.1-tts-flash';

export function isAliDesignModel(value: unknown): value is AliModel {
  return typeof value === 'string' && (ALI_DESIGN_MODEL_IDS as readonly string[]).includes(value);
}

export function designSaveEngine(engine: DesignEngineId): LocalEngineId {
  return engine === 'voxcpm' ? 'voxcpm' : 'cosyvoice';
}

export interface DesignOriginInput {
  engine: DesignEngineId;
  model?: string;
  prompt: string;
  previewText: string;
}

export interface DesignOriginMeta {
  source: 'design';
  engine: DesignEngineId;
  model?: string;
  prompt: string;
  preview_text: string;
}

export function designOrigin(input: DesignOriginInput): DesignOriginMeta {
  const model = input.model?.trim();
  return {
    source: 'design',
    engine: input.engine,
    ...(model ? { model } : {}),
    prompt: input.prompt.trim().slice(0, 500),
    preview_text: input.previewText.trim().slice(0, 500),
  };
}

/** Engine binding created when a designed voice is saved. */
export function designBinding(
  engine: DesignEngineId,
  voiceId: string | undefined,
  model?: string,
): NonNullable<Voice['bindings']> | null {
  if (!voiceId || engine === 'voxcpm') return null;
  if (engine === 'ali') {
    return {
      ali: {
        id: voiceId,
        ...(isAliDesignModel(model) ? { model } : {}),
      },
    };
  }
  return { minimax: { id: voiceId } };
}

/** "我的云端音色" entry for a designed cloud voice (local for VoxCPM2). */
export function designCloudRecord(
  engine: DesignEngineId,
  voiceId: string | undefined,
  name: string,
  model?: string,
  now: number = Date.now(),
): CloudVoiceRecord | null {
  if (!voiceId || engine === 'voxcpm') return null;
  const label = name.trim().slice(0, 40) || voiceId;
  return {
    id: voiceId,
    name: label,
    engine,
    createdAt: now,
    kind: 'design',
    ...(engine === 'ali' && isAliDesignModel(model) ? { model } : {}),
  };
}
