// The renderer-side "我的云端音色" list. Provider-side voice ids are created by
// the main process; this file only remembers the label, the owning engine and
// (for Ali) the model the voice is bound to. localStorage is hand-editable, so
// loading sanitises every row.
import type { AliModel, CloudEngineId } from '../types';

export const CLOUD_VOICES_KEY = 'cosy-cloud-voices';
export const CLOUD_VOICES_CAP = 100;

export interface CloudVoiceRecord {
  id: string;
  name: string;
  engine: CloudEngineId;
  createdAt: number;
  /** ali: the voice only works with this model */
  model?: AliModel;
  /** ali/minimax: 'design' for designed voices (clone remains the default when absent) */
  kind?: 'clone' | 'design';
}

/** Accepts the confirmed Qwen-Audio 3.x models and qwen3-tts-flash only. */
const ALI_MODEL_RE = /^(?:qwen-audio-3\.[01]-tts-(?:flash|plus)|qwen3-tts-flash)$/;

export function sanitizeCloudVoices(raw: unknown): CloudVoiceRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: CloudVoiceRecord[] = [];
  const seen = new Set<string>();
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.id !== 'string' || !r.id.trim()) continue;
    if (r.engine !== 'volc' && r.engine !== 'ali' && r.engine !== 'minimax') continue;
    const id = r.id.trim().slice(0, 256);
    const key = `${r.engine}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const name = typeof r.name === 'string' && r.name.trim()
      ? r.name.trim().slice(0, 40)
      : id;
    const rec: CloudVoiceRecord = {
      id,
      name,
      engine: r.engine,
      createdAt: typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
        ? r.createdAt
        : 0,
    };
    if (r.engine === 'ali' && typeof r.model === 'string' && ALI_MODEL_RE.test(r.model)) {
      rec.model = r.model as AliModel;
    }
    if ((r.engine === 'ali' || r.engine === 'minimax') && (r.kind === 'clone' || r.kind === 'design')) {
      rec.kind = r.kind;
    }
    out.push(rec);
    if (out.length >= CLOUD_VOICES_CAP) break;
  }
  return out;
}

export function loadCloudVoices(): CloudVoiceRecord[] {
  try {
    const text = localStorage.getItem(CLOUD_VOICES_KEY);
    if (text == null) return [];
    const clean = sanitizeCloudVoices(JSON.parse(text));
    if (JSON.stringify(clean) !== text) {
      try {
        localStorage.setItem(CLOUD_VOICES_KEY, JSON.stringify(clean));
      } catch {
        /* storage full — the in-memory copy is still correct */
      }
    }
    return clean;
  } catch {
    return [];
  }
}

export function saveCloudVoices(list: CloudVoiceRecord[]): void {
  try {
    localStorage.setItem(CLOUD_VOICES_KEY, JSON.stringify(list));
  } catch {
    /* storage blocked */
  }
}

/** Newest first, same voice id never twice per engine. */
export function addCloudVoiceRecord(
  list: CloudVoiceRecord[],
  rec: CloudVoiceRecord,
): CloudVoiceRecord[] {
  const next = [rec, ...list.filter((v) => !(v.engine === rec.engine && v.id === rec.id))];
  return next.slice(0, CLOUD_VOICES_CAP);
}

export function removeCloudVoiceRecord(
  list: CloudVoiceRecord[],
  engine: CloudEngineId,
  id: string,
): CloudVoiceRecord[] {
  return list.filter((v) => !(v.engine === engine && v.id === id));
}

export function cloudVoiceEngineLabel(engine: CloudEngineId): string {
  if (engine === 'volc') return '火山引擎';
  if (engine === 'ali') return '百炼';
  return 'MiniMax';
}
