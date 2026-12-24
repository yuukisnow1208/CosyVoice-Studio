// Pure helpers for reference-clip selection, silence snapping and transcript
// pairing. Shared by the clone flow now and the voice trimming tool later.

export interface TimeRange {
  start: number;
  end: number;
}

export interface ClipLimits {
  minSeconds: number;
  maxSeconds: number;
}

export interface SilenceRun {
  start: number;
  end: number;
}

export type ClipRangeReason = 'invalid' | 'too_short' | 'too_long';

export type ClipRangeResult =
  | { ok: true; range: TimeRange }
  | { ok: false; reason: ClipRangeReason; message: string };

export interface SilenceOptions {
  frameSeconds?: number;
  minSilenceSeconds?: number;
}

export type ClipTranscriptReason = 'ok' | 'missing_text' | 'no_asr' | 'empty_asr' | 'cancelled';

export interface ClipTranscriptContext {
  clipApplied: boolean;
  text: string;
  asrAvailable: boolean;
  asrAttempted: boolean;
  asrCancelled: boolean;
  asrText: string;
}

export interface ClipTranscriptDecision {
  ok: boolean;
  reason: ClipTranscriptReason;
  message: string;
}

function roundMs(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function clampTo(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

export function normalizeClipRange(
  range: TimeRange,
  duration: number,
  limits: ClipLimits,
): ClipRangeResult {
  const start = Number(range.start);
  const end = Number(range.end);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(duration) || duration <= 0) {
    return { ok: false, reason: 'invalid', message: '片段无效' };
  }
  if (start < -1e-6 || end > duration + 0.01 || end <= start) {
    return { ok: false, reason: 'invalid', message: '片段无效' };
  }
  const length = end - start;
  const minSeconds = Math.max(0, Number(limits.minSeconds) || 0);
  const maxSeconds = Math.max(0.05, Number(limits.maxSeconds) || duration);
  if (minSeconds > 0 && length < minSeconds - 0.05) {
    return { ok: false, reason: 'too_short', message: `片段过短，至少 ${minSeconds} 秒` };
  }
  if (length > maxSeconds + 0.05) {
    return { ok: false, reason: 'too_long', message: `片段超过 ${maxSeconds} 秒` };
  }
  return { ok: true, range: { start: roundMs(start), end: roundMs(end) } };
}

export function clampClipRange(range: TimeRange, duration: number, limits: ClipLimits): TimeRange {
  if (!Number.isFinite(duration) || duration <= 0) return { start: 0, end: 0 };
  const minLen = Math.min(duration, Math.max(0.05, Number(limits.minSeconds) || 0));
  const maxLen = Math.min(duration, Math.max(minLen, Number(limits.maxSeconds) || duration));
  let start = clampTo(Number.isFinite(range.start) ? range.start : 0, 0, duration);
  let end = clampTo(Number.isFinite(range.end) ? range.end : duration, 0, duration);
  if (end < start) end = start;
  if (end - start > maxLen) end = start + maxLen;
  if (end - start < minLen) {
    end = Math.min(duration, start + minLen);
    if (end - start < minLen) start = Math.max(0, end - minLen);
  }
  return { start: roundMs(start), end: roundMs(end) };
}

export function sliceMonoSamples(
  samples: Float32Array,
  rate: number,
  range: TimeRange,
): Float32Array {
  if (!(rate > 0) || samples.length === 0) return new Float32Array(0);
  const startIdx = clampTo(Math.floor(range.start * rate), 0, samples.length);
  const endIdx = clampTo(Math.ceil(range.end * rate), startIdx, samples.length);
  return samples.slice(startIdx, endIdx);
}

export function detectSilenceRuns(
  samples: Float32Array,
  rate: number,
  options: SilenceOptions = {},
): SilenceRun[] {
  if (!(rate > 0) || samples.length === 0) return [];
  const frameSeconds = options.frameSeconds ?? 0.02;
  const minSilenceSeconds = options.minSilenceSeconds ?? 0.3;
  const frameLen = Math.max(1, Math.floor(rate * frameSeconds));
  const frameCount = Math.floor(samples.length / frameLen);
  if (frameCount === 0) return [];

  const db = new Array<number>(frameCount);
  for (let f = 0; f < frameCount; f += 1) {
    const offset = f * frameLen;
    let sumSq = 0;
    for (let i = 0; i < frameLen; i += 1) {
      const s = samples[offset + i];
      sumSq += s * s;
    }
    db[f] = 20 * Math.log10(Math.sqrt(sumSq / frameLen) + 1e-8);
  }
  const sorted = db.slice().sort((a, b) => a - b);
  const pct = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  const noise = pct(0.1);
  const speech = pct(0.9);
  const threshold = clampTo(
    noise + clampTo((speech - noise) * 0.35, 6, 12),
    -55,
    -25,
  );

  const runs: SilenceRun[] = [];
  let startFrame = -1;
  for (let f = 0; f <= frameCount; f += 1) {
    const silent = f < frameCount && db[f] <= threshold;
    if (silent && startFrame < 0) startFrame = f;
    if (!silent && startFrame >= 0) {
      const start = startFrame * frameSeconds;
      const end = f * frameSeconds;
      if (end - start >= minSilenceSeconds - 1e-6) runs.push({ start, end });
      startFrame = -1;
    }
  }
  return runs;
}

function silenceTargets(runs: SilenceRun[]): number[] {
  return runs.map((r) => (r.start + r.end) / 2);
}

export function snapRangeToSilence(
  range: TimeRange,
  silenceRuns: SilenceRun[],
  duration: number,
  limits: ClipLimits,
  toleranceSeconds = 0.6,
): TimeRange {
  const base = clampClipRange(range, duration, limits);
  const targets = silenceTargets(silenceRuns);
  if (targets.length === 0) return base;
  const snapEdge = (value: number): number => {
    let best = value;
    let bestDist = toleranceSeconds + 1e-9;
    for (const target of targets) {
      if (target < 0 || target > duration) continue;
      const dist = Math.abs(target - value);
      if (dist <= bestDist) {
        best = target;
        bestDist = dist;
      }
    }
    return best;
  };
  const snapped = { start: snapEdge(base.start), end: snapEdge(base.end) };
  const checked = normalizeClipRange(snapped, duration, limits);
  if (checked.ok) return checked.range;
  return base;
}

export function pickInitialClipRange(
  samples: Float32Array,
  rate: number,
  limits: ClipLimits,
): TimeRange {
  const duration = rate > 0 ? samples.length / rate : 0;
  if (!(duration > 0)) return { start: 0, end: 0 };
  const maxLen = Math.min(duration, Math.max(0.05, Number(limits.maxSeconds) || duration));
  if (duration <= maxLen + 0.05) return { start: 0, end: roundMs(duration) };
  const base = clampClipRange({ start: 0, end: maxLen }, duration, limits);
  const runs = detectSilenceRuns(samples, rate);
  return snapRangeToSilence(base, runs, duration, limits);
}

export function decideClipTranscript(ctx: ClipTranscriptContext): ClipTranscriptDecision {
  if (!ctx.clipApplied) return { ok: true, reason: 'ok', message: '' };
  if (String(ctx.text || '').trim()) return { ok: true, reason: 'ok', message: '' };
  if (ctx.asrCancelled) {
    return {
      ok: false,
      reason: 'cancelled',
      message: '已取消识别，请填写与片段一致的参考文本',
    };
  }
  if (!ctx.asrAvailable) {
    return {
      ok: false,
      reason: 'no_asr',
      message: '没有可用的语音识别，请填写与片段一致的参考文本',
    };
  }
  if (ctx.asrAttempted && !String(ctx.asrText || '').trim()) {
    return {
      ok: false,
      reason: 'empty_asr',
      message: '未识别到文字，请手动填写与片段一致的参考文本',
    };
  }
  return {
    ok: false,
    reason: 'missing_text',
    message: '请为所选片段填写或识别一致的参考文本',
  };
}
