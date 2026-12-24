import type { LocalEngineId, Voice } from './types';
import {
  isProviderNoRef, providerById, providerLanguageOptions, providerPromptAutoTrim,
  providerPromptMaxSeconds, providerPromptMinSeconds, providerRequiresPromptText,
} from './providers';

export interface VoiceFitOptions {
  voxMode?: string;
}

export interface VoiceFit {
  engine: LocalEngineId;
  status: 'ready' | 'warn' | 'blocked';
  reason: string;
  hints: string[];
  summaryParts: string[];
  duration: number;
  maxSeconds: number;
  hasPromptText: boolean;
  promptLang: string;
  overLimit: boolean;
  resampled: boolean;
  truncated: boolean;
  languageUnsupported: boolean;
  noRef: boolean;
}

/** Whether a shared voice satisfies the reference constraints of one target engine. */
export function voiceFit(voice: Voice, engine: LocalEngineId, opts: VoiceFitOptions = {}): VoiceFit {
  const provider = providerById(engine);
  const maxSeconds = providerPromptMaxSeconds(engine);
  const minSeconds = providerPromptMinSeconds(engine);
  const autoTrim = providerPromptAutoTrim(engine);
  const modeDefault = String(provider?.param_schema?.find((f) => f.key === 'mode')?.default || 'clone');
  const voxMode = opts.voxMode || modeDefault;
  const noRef = engine === 'voxcpm' && isProviderNoRef(engine, { mode: voxMode });
  const duration = Number(voice.duration) || 0;
  const hasPromptText = !!String(voice.prompt_text || '').trim() || voice.has_prompt_text === true;
  const promptTextLen = String(voice.prompt_text || '').trim().length;
  const promptLang = String(voice.prompt_lang || 'auto').toLowerCase();
  const sourceDuration = Number(voice.source_duration) || duration;
  const sourceRate = Number(voice.source_sample_rate) || 0;
  const storedRate = Number(voice.stored_rate) || 0;
  const resampled = !!voice.resampled || (!!sourceRate && !!storedRate && sourceRate !== storedRate);
  const truncated = !!voice.truncated || sourceDuration > duration + 0.05;

  if (noRef) {
    return {
      engine, status: 'ready', reason: '', hints: [], summaryParts: ['当前模式无需参考音色'],
      duration, maxSeconds, hasPromptText, promptLang, overLimit: false,
      resampled: false, truncated: false, languageUnsupported: false, noRef: true,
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
  const langOptions = providerLanguageOptions(engine).map((o) => o.value.toLowerCase());
  const languageUnsupported = engine === 'gsv5' && promptLang !== 'auto' && !langOptions.includes(promptLang);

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
  if (!underLimit && duration > 0 && duration < Math.max(5, minSeconds)) {
    hints.push('参考音频较短');
    warn = true;
  }
  if (overLimit && autoTrim) {
    hints.push(`超过 ${maxSeconds} 秒，将截取前 ${(maxSeconds - 0.1).toFixed(1)} 秒`);
    warn = true;
  }
  if (resampled && sourceRate && storedRate) {
    hints.push(`已重采样 ${Math.round(sourceRate / 100) / 10} kHz → ${Math.round(storedRate / 100) / 10} kHz`);
  }
  if (truncated) hints.push(`源音频 ${sourceDuration.toFixed(1)} 秒已截断`);

  let status: VoiceFit['status'] = warn ? 'warn' : 'ready';
  let reason = '';
  if (requiresText && !hasPromptText) {
    status = 'blocked';
    reason = engine === 'voxcpm' && voxMode === 'ultimate' ? '极致克隆需要参考文本' : '缺少参考文本';
  } else if (underLimit) {
    status = 'blocked';
    reason = `参考音频 ${duration.toFixed(1)} 秒，低于 ${provider?.name || engine} 下限 ${minSeconds} 秒`;
  } else if (overLimit && !autoTrim) {
    status = 'blocked';
    reason = `参考音频 ${duration.toFixed(1)} 秒，超过 ${provider?.name || engine} 上限 ${maxSeconds} 秒`;
  }

  return {
    engine, status, reason, hints, summaryParts, duration, maxSeconds, hasPromptText, promptLang,
    overLimit, resampled, truncated, languageUnsupported, noRef: false,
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
