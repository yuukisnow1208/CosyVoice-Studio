export type QualityGrade = 'good' | 'fair' | 'poor';

export type QualityIssue =
  | 'short'
  | 'long'
  | 'lowRate'
  | 'clipping'
  | 'silence'
  | 'lowVolume'
  | 'noisy'
  | 'silent';

export interface AudioQuality {
  duration: number;
  rate: number;
  peakDb: number;
  rmsDb: number;
  noiseDb: number;
  snrDb: number;
  clippingPct: number;
  silencePct: number;
  leadSilence: number;
  tailSilence: number;
}

const ANALYZE_CAP_SECONDS = 120;

function toDb(v: number): number {
  return 20 * Math.log10(Math.max(v, 1e-9));
}

export function measureAudio(samples: Float32Array, rate: number): AudioQuality {
  const safeRate = rate > 0 ? rate : 1;
  const duration = samples.length / safeRate;
  const limit = Math.min(samples.length, Math.floor(safeRate * ANALYZE_CAP_SECONDS));
  if (limit <= 0) {
    return {
      duration, rate: safeRate, peakDb: -90, rmsDb: -90, noiseDb: -90, snrDb: 0,
      clippingPct: 0, silencePct: 1, leadSilence: 0, tailSilence: 0,
    };
  }

  let peak = 0;
  let clipped = 0;
  for (let i = 0; i < limit; i++) {
    const s = samples[i];
    const a = Math.abs(s);
    if (a > peak) peak = a;
    if (a >= 0.985) clipped++;
  }
  const peakDb = toDb(peak);

  const frame = Math.max(1, Math.round(safeRate * 0.02));
  const frameCount = Math.floor(limit / frame);
  const frames: number[] = [];
  for (let f = 0; f < frameCount; f++) {
    let acc = 0;
    const start = f * frame;
    for (let i = 0; i < frame; i++) {
      const s = samples[start + i];
      acc += s * s;
    }
    frames.push(toDb(Math.sqrt(acc / frame)));
  }

  const silenceThreshold = Math.max(-50, peakDb - 40);
  let silentFrames = 0;
  let activeSumSq = 0;
  let activeCount = 0;
  for (let f = 0; f < frameCount; f++) {
    const db = frames[f];
    if (db < silenceThreshold) {
      silentFrames++;
      continue;
    }
    activeCount++;
    let acc = 0;
    const start = f * frame;
    for (let i = 0; i < frame; i++) {
      const s = samples[start + i];
      acc += s * s;
    }
    activeSumSq += acc / frame;
  }
  const activeDb = activeCount > 0 ? toDb(Math.sqrt(activeSumSq / activeCount)) : -90;

  let leadSilence = 0;
  for (let f = 0; f < frameCount && frames[f] < silenceThreshold; f++) leadSilence++;
  let tailSilence = 0;
  for (let f = frameCount - 1; f >= 0 && frames[f] < silenceThreshold; f--) tailSilence++;
  if (silentFrames === frameCount) leadSilence = frameCount;

  const sorted = frames.slice().sort((a, b) => a - b);
  const rawNoise = sorted.length
    ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.1))]
    : -90;
  const noiseDb = Math.round(Math.max(-90, rawNoise) * 10) / 10;
  const snrDb = activeCount > 0 ? Math.max(0, activeDb - Math.min(noiseDb, activeDb)) : 0;
  const frameSec = frame / safeRate;
  const clipPct = (clipped / limit) * 100;

  return {
    duration,
    rate: safeRate,
    peakDb: Math.round(peakDb * 10) / 10,
    rmsDb: Math.round((activeCount > 0 ? activeDb : -90) * 10) / 10,
    noiseDb: Math.round(noiseDb * 10) / 10,
    snrDb: Math.round(snrDb * 10) / 10,
    clippingPct: Math.round(clipPct * 100) / 100,
    silencePct: frameCount > 0 ? silentFrames / frameCount : 1,
    leadSilence: Math.round(leadSilence * frameSec * 100) / 100,
    tailSilence: Math.round(tailSilence * frameSec * 100) / 100,
  };
}

export function qualityIssues(q: AudioQuality, minSec: number, maxSec: number): QualityIssue[] {
  const issues: QualityIssue[] = [];
  if (q.duration < minSec) issues.push('short');
  if (q.duration > maxSec) issues.push('long');
  if (q.rate < 16000) issues.push('lowRate');
  if (q.rmsDb < -55) {
    issues.push('silent');
    return issues;
  }
  if (q.clippingPct >= 1) issues.push('clipping');
  if (q.rmsDb < -38) issues.push('lowVolume');
  if (q.silencePct > 0.6) issues.push('silence');
  if (q.silencePct < 0.9 && q.noiseDb < q.rmsDb - 2 && (q.snrDb < 10 || q.noiseDb > -38)) issues.push('noisy');
  return issues;
}

export function qualityGrade(issues: QualityIssue[]): QualityGrade {
  if (issues.length === 0) return 'good';
  if (issues.some((i) => i === 'silent' || i === 'clipping' || i === 'short')) return 'poor';
  return 'fair';
}

export function qualityIssueLabel(issue: QualityIssue, maxSec: number): string {
  switch (issue) {
    case 'short': return '样本太短';
    case 'long': return `超过 ${maxSec} 秒，需选择片段`;
    case 'lowRate': return '采样率偏低';
    case 'clipping': return '存在削波失真';
    case 'silence': return '静音偏多';
    case 'lowVolume': return '音量偏低';
    case 'noisy': return '背景噪声较大';
    case 'silent': return '几乎没有声音';
  }
}

export function qualityIssueDetail(issue: QualityIssue, q: AudioQuality, maxSec: number): string {
  switch (issue) {
    case 'short': return `样本太短（${q.duration.toFixed(1)} 秒）`;
    case 'long': return `超过 ${maxSec} 秒，需选择片段（当前 ${q.duration.toFixed(1)} 秒）`;
    case 'lowRate': return `采样率偏低（${Math.round(q.rate / 100) / 10} kHz）`;
    case 'clipping': return `存在削波失真（${q.clippingPct.toFixed(2)}%）`;
    case 'silence': return `静音偏多（${Math.round(q.silencePct * 100)}%）`;
    case 'lowVolume': return `音量偏低（${q.rmsDb.toFixed(1)} dB）`;
    case 'noisy': return `背景噪声较大（信噪比 ${q.snrDb.toFixed(1)} dB，底噪 ${q.noiseDb.toFixed(1)} dB）`;
    case 'silent': return `几乎没有声音（响度 ${q.rmsDb.toFixed(1)} dB）`;
  }
}

export function qualityGradeLabel(grade: QualityGrade): string {
  if (grade === 'good') return '良好';
  if (grade === 'fair') return '一般';
  return '较差';
}
