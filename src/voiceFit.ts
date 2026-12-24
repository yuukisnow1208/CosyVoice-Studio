import type { LocalEngineId, Voice } from './types';
import {
  isProviderNoRef, providerById, providerLanguageOptions, providerNormalizePromptLang,
  providerPromptMaxSeconds, providerPromptMinSeconds,
  providerRequiresPromptText, providerUsesPromptLang,
} from './providers';
import {
  qualityIssueDetail, qualityIssues,
  type AudioQuality, type QualityIssue,
} from './audioQuality';

export interface VoiceFitOptions {
  voxMode?: string;
  quality?: AudioQuality | null;
}

export type VoiceCheckStatus = 'ok' | 'warn' | 'bad';
export type VoiceCheckKey = 'duration' | 'rate' | 'silence' | 'clipping' | 'loudness' | 'snr';

export interface VoiceQualityCheck {
  key: VoiceCheckKey;
  label: string;
  status: VoiceCheckStatus;
  value: string;
  issue?: QualityIssue;
  detail?: string;
}

export interface VoiceQualityFit {
  metrics: AudioQuality;
  issues: QualityIssue[];
  checks: VoiceQualityCheck[];
}

export interface VoiceFit {
  engine: LocalEngineId;
  status: 'ready' | 'warn' | 'blocked';
  reason: string;
  hints: string[];
  summaryParts: string[];
  duration: number;
  minSeconds: number;
  maxSeconds: number;
  hasPromptText: boolean;
  promptLang: string;
  overLimit: boolean;
  underLimit: boolean;
  resampled: boolean;
  truncated: boolean;
  languageUnsupported: boolean;
  noRef: boolean;
  quality: VoiceQualityFit | null;
}

function fmtKHz(rate: number): string {
  return `${Math.round(rate / 100) / 10} kHz`;
}

function buildQualityFit(
  q: AudioQuality,
  minSeconds: number,
  maxSeconds: number,
  fit: { underLimit: boolean; overLimit: boolean; duration: number; shortHint: boolean; languageUnsupported?: boolean },
): VoiceQualityFit {
  const issues = qualityIssues(q, minSeconds, maxSeconds);
  const checks: VoiceQualityCheck[] = [];
  const addIssue = (key: VoiceQualityCheck['key'], label: string, value: string, issue?: QualityIssue, status: VoiceCheckStatus = 'ok'): void => {
    checks.push({
      key, label, status, value,
      ...(issue ? { issue, detail: qualityIssueDetail(issue, q, maxSeconds) } : {}),
    });
  };

  const durStatus: VoiceCheckStatus = fit.overLimit || fit.underLimit ? 'bad' : (fit.shortHint ? 'warn' : 'ok');
  const durIssue: QualityIssue | undefined = fit.overLimit ? 'long' : fit.underLimit ? 'short' : undefined;
  const durDetail = fit.overLimit
    ? qualityIssueDetail('long', q, maxSeconds)
    : fit.underLimit
      ? qualityIssueDetail('short', q, maxSeconds)
      : (fit.shortHint ? '参考音频较短' : undefined);
  checks.push({
    key: 'duration',
    label: '时长',
    status: durStatus,
    value: minSeconds > 0
      ? `${fit.duration.toFixed(1)} 秒（${minSeconds}–${maxSeconds} 秒）`
      : `${fit.duration.toFixed(1)} 秒（上限 ${maxSeconds} 秒）`,
    ...(durIssue ? { issue: durIssue } : {}),
    ...(durDetail ? { detail: durDetail } : {}),
  });

  addIssue('rate', '采样率', fmtKHz(q.rate),
    issues.includes('lowRate') ? 'lowRate' : undefined,
    issues.includes('lowRate') ? 'warn' : 'ok');

  if (issues.includes('silent')) {
    addIssue('loudness', '响度', `${q.rmsDb.toFixed(1)} dB`, 'silent', 'bad');
    addIssue('silence', '静音比例', `${Math.round(q.silencePct * 100)}%`, 'silent', 'bad');
    addIssue('clipping', '削波', `${q.clippingPct.toFixed(2)}%`,
      issues.includes('clipping') ? 'clipping' : undefined,
      issues.includes('clipping') ? 'bad' : 'ok');
    addIssue('snr', '信噪比', `${q.snrDb.toFixed(1)} dB`, undefined, 'ok');
    return { metrics: q, issues, checks };
  }

  addIssue('silence', '静音比例', `${Math.round(q.silencePct * 100)}%`,
    issues.includes('silence') ? 'silence' : undefined,
    issues.includes('silence') ? 'warn' : 'ok');
  addIssue('clipping', '削波', `${q.clippingPct.toFixed(2)}%`,
    issues.includes('clipping') ? 'clipping' : undefined,
    issues.includes('clipping') ? 'bad' : 'ok');
  addIssue('loudness', '响度', `${q.rmsDb.toFixed(1)} dB`,
    issues.includes('lowVolume') ? 'lowVolume' : undefined,
    issues.includes('lowVolume') ? 'warn' : 'ok');
  addIssue('snr', '信噪比', `${q.snrDb.toFixed(1)} dB`,
    issues.includes('noisy') ? 'noisy' : undefined,
    issues.includes('noisy') ? 'warn' : 'ok');
  return { metrics: q, issues, checks };
}

/** Whether a shared voice satisfies the reference constraints of one target engine. */
export function voiceFit(voice: Voice, engine: LocalEngineId, opts: VoiceFitOptions = {}): VoiceFit {
  const provider = providerById(engine);
  const maxSeconds = providerPromptMaxSeconds(engine);
  const minSeconds = providerPromptMinSeconds(engine);
  const modeDefault = String(provider?.param_schema?.find((f) => f.key === 'mode')?.default || 'clone');
  const voxMode = opts.voxMode || modeDefault;
  const noRef = engine === 'voxcpm' && isProviderNoRef(engine, { mode: voxMode });
  const duration = Number(voice.duration) || 0;
  const hasPromptText = !!String(voice.prompt_text || '').trim() || voice.has_prompt_text === true;
  const promptTextLen = String(voice.prompt_text || '').trim().length;
  const promptLang = providerNormalizePromptLang(engine, voice.prompt_lang || 'auto');
  const sourceDuration = Number(voice.source_duration) || duration;
  const sourceRate = Number(voice.source_sample_rate) || 0;
  const storedRate = Number(voice.stored_rate) || 0;
  const resampled = !!voice.resampled || (!!sourceRate && !!storedRate && sourceRate !== storedRate);
  const truncated = !!voice.truncated || sourceDuration > duration + 0.05;

  if (noRef) {
    return {
      engine, status: 'ready', reason: '', hints: [], summaryParts: ['当前模式无需参考音色'],
      duration, minSeconds, maxSeconds, hasPromptText, promptLang, overLimit: false, underLimit: false,
      resampled: false, truncated: false, languageUnsupported: false, noRef: true, quality: null,
    };
  }

  const summaryParts: string[] = [
    hasPromptText ? `参考文本 ${promptTextLen} 字` : '无参考文本',
  ];
  if (duration > 0) summaryParts.push(`${duration.toFixed(1)}s`);
  if (promptLang !== 'auto') summaryParts.push(`参考语种 ${promptLang.toUpperCase()}`);
  if (resampled && sourceRate && storedRate) summaryParts.push('已重采样');
  if (truncated) summaryParts.push('已截断');

  const requiresText = providerRequiresPromptText(engine)
    || (engine === 'voxcpm' && voxMode === 'ultimate');
  const overLimit = duration > 0 && duration > maxSeconds + 0.05;
  const underLimit = minSeconds > 0 && duration > 0 && duration < minSeconds - 0.05;
  const shortHint = !underLimit && duration > 0 && duration < Math.max(5, minSeconds);
  const langOptions = providerLanguageOptions(engine).map((o) => o.value.toLowerCase());
  const languageUnsupported = providerUsesPromptLang(engine)
    && promptLang !== 'auto' && !langOptions.includes(promptLang);

  const quality = opts.quality
    ? buildQualityFit(opts.quality, minSeconds, maxSeconds, {
      underLimit, overLimit, duration, shortHint, languageUnsupported,
    })
    : null;

  const hints: string[] = [];
  let warn = false;
  if (!hasPromptText && !requiresText) {
    hints.push('未填参考文本');
    warn = true;
  }
  if (languageUnsupported) {
    hints.push(`参考语种 ${promptLang.toUpperCase()} 不受支持，将自动识别`);
    warn = true;
  }
  if (shortHint) {
    hints.push('参考音频较短');
    warn = true;
  }
  if (overLimit) {
    hints.push(`超过 ${maxSeconds} 秒，需选择片段`);
  }
  if (resampled && sourceRate && storedRate) {
    hints.push(`已重采样 ${fmtKHz(sourceRate)} → ${fmtKHz(storedRate)}`);
  }
  if (truncated) hints.push(`源音频 ${sourceDuration.toFixed(1)} 秒已截断`);
  if (quality) {
    for (const issue of quality.issues) {
      if (issue === 'long' || issue === 'short') continue;
      const detail = qualityIssueDetail(issue, quality.metrics, maxSeconds);
      if (!hints.includes(detail)) hints.push(detail);
    }
    if (quality.issues.some((i) => i !== 'long' && i !== 'short')) warn = true;
  }

  let status: VoiceFit['status'] = warn ? 'warn' : 'ready';
  let reason = '';
  if (requiresText && !hasPromptText) {
    status = 'blocked';
    reason = engine === 'voxcpm' && voxMode === 'ultimate' ? '极致克隆需要参考文本' : '缺少参考文本';
  } else if (underLimit) {
    status = 'blocked';
    reason = `参考音频 ${duration.toFixed(1)} 秒，低于 ${provider?.name || engine} 下限 ${minSeconds} 秒`;
  } else if (overLimit) {
    status = 'blocked';
    reason = `参考音频 ${duration.toFixed(1)} 秒，超过 ${provider?.name || engine} 上限 ${maxSeconds} 秒`;
  }

  return {
    engine, status, reason, hints, summaryParts, duration, minSeconds, maxSeconds, hasPromptText, promptLang,
    overLimit, underLimit, resampled, truncated, languageUnsupported, noRef: false, quality,
  };
}

/** One-line summary for tooltips: blocked reason first, then hints, then facts (deduped). */
export function voiceFitTitle(fit: VoiceFit | null | undefined): string | undefined {
  if (!fit) return undefined;
  const parts = [
    ...(fit.status === 'blocked' ? [fit.reason] : []),
    ...fit.hints,
    ...fit.summaryParts,
  ].filter(Boolean);
  return [...new Set(parts)].join(' · ') || undefined;
}
