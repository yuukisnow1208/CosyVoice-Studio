import { ALI_VOICES, MINIMAX_VOICES, VOLC_VOICES, langLabel } from './catalog';
import { cloudEngineShort } from './engines';
import type { CloudVoice } from './catalog';
import type { CloudEngineId } from '../types';

/** Stable hue for a cloud voice id (cloud rows have no catalog hue). */
export function hashHue(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return h % 360;
}

function genderLabel(gender: CloudVoice['gender']): string {
  return gender === 'female' ? '女' : gender === 'male' ? '男' : '';
}

export function voiceTags(v: CloudVoice): string {
  const langs = v.langs.map(langLabel).join('/');
  return [genderLabel(v.gender), langs, v.category].filter(Boolean).join(' · ');
}

/** Name, tags and hue for the compact current-voice card. A cloned/designed
 *  id has no catalog row, so fall back to the id itself. */
export function cloudVoiceMeta(
  engine: CloudEngineId,
  voiceId: string,
): { name: string; tags: string; hue: number } {
  const list = engine === 'volc'
    ? VOLC_VOICES
    : engine === 'ali' ? ALI_VOICES : MINIMAX_VOICES;
  const hit = list.find((v) => v.id === voiceId);
  if (hit) return { name: hit.name, tags: voiceTags(hit), hue: hashHue(hit.id) };
  return {
    name: voiceId,
    tags: `自定义音色 · ${cloudEngineShort(engine)}`,
    hue: hashHue(voiceId),
  };
}
