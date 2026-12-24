import { TriangleAlert } from 'lucide-react';
import { qualityIssueDetail, qualityIssues } from '../audioQuality';
import type { AudioQuality, QualityIssue } from '../audioQuality';

export type QualityCheckStatus = 'ok' | 'warn' | 'bad';
export type QualityCheckKey = 'duration' | 'rate' | 'silence' | 'clipping' | 'loudness' | 'snr';

export interface QualityCheck {
  key: QualityCheckKey;
  label: string;
  status: QualityCheckStatus;
  value: string;
  issue?: QualityIssue;
  detail?: string;
}

function fmtKHz(rate: number): string {
  return `${Math.round(rate / 100) / 10} kHz`;
}

const STATUS_TEXT: Record<QualityCheckStatus, string> = {
  ok: '正常',
  warn: '注意',
  bad: '异常',
};

/** Concrete sample metrics, matching voiceFit's labels and thresholds. */
export function buildQualityChecks(
  q: AudioQuality,
  minSeconds: number,
  maxSeconds: number,
): { checks: QualityCheck[]; issues: QualityIssue[] } {
  const issues = qualityIssues(q, minSeconds, maxSeconds);
  const overLimit = q.duration > maxSeconds + 0.05;
  const underLimit = minSeconds > 0 && q.duration > 0 && q.duration < minSeconds - 0.05;
  const shortHint = !underLimit && q.duration > 0 && q.duration < Math.max(5, minSeconds);
  const durIssue: QualityIssue | undefined = overLimit ? 'long' : underLimit ? 'short' : undefined;
  const durDetail = overLimit
    ? qualityIssueDetail('long', q, maxSeconds)
    : underLimit
      ? qualityIssueDetail('short', q, maxSeconds)
      : shortHint ? '参考音频较短' : undefined;

  const checks: QualityCheck[] = [];
  const add = (
    key: QualityCheckKey,
    label: string,
    value: string,
    status: QualityCheckStatus = 'ok',
    issue?: QualityIssue,
  ) => {
    checks.push({
      key, label, status, value,
      ...(issue ? { issue, detail: qualityIssueDetail(issue, q, maxSeconds) } : {}),
    });
  };

  checks.push({
    key: 'duration',
    label: '时长',
    status: overLimit || underLimit ? 'bad' : shortHint ? 'warn' : 'ok',
    value: minSeconds > 0
      ? `${q.duration.toFixed(1)} 秒（${minSeconds}–${maxSeconds} 秒）`
      : `${q.duration.toFixed(1)} 秒（上限 ${maxSeconds} 秒）`,
    ...(durIssue ? { issue: durIssue } : {}),
    ...(durDetail ? { detail: durDetail } : {}),
  });

  add('rate', '采样率', fmtKHz(q.rate),
    issues.includes('lowRate') ? 'warn' : 'ok',
    issues.includes('lowRate') ? 'lowRate' : undefined);

  const silent = issues.includes('silent');
  add('silence', '静音比例', `${Math.round(q.silencePct * 100)}%`,
    silent ? 'bad' : issues.includes('silence') ? 'warn' : 'ok',
    silent ? 'silent' : issues.includes('silence') ? 'silence' : undefined);

  add('clipping', '削波', `${q.clippingPct.toFixed(2)}%`,
    issues.includes('clipping') ? 'bad' : 'ok',
    issues.includes('clipping') ? 'clipping' : undefined);

  add('loudness', '响度', `${q.rmsDb.toFixed(1)} dB`,
    silent ? 'bad' : issues.includes('lowVolume') ? 'warn' : 'ok',
    silent ? 'silent' : issues.includes('lowVolume') ? 'lowVolume' : undefined);

  add('snr', '信噪比', `${q.snrDb.toFixed(1)} dB`,
    !silent && issues.includes('noisy') ? 'warn' : 'ok',
    !silent && issues.includes('noisy') ? 'noisy' : undefined);

  return { checks, issues };
}

interface CloneQualityChecksProps {
  quality: AudioQuality;
  minSeconds: number;
  maxSeconds: number;
}

export function CloneQualityChecks({ quality, minSeconds, maxSeconds }: CloneQualityChecksProps) {
  const { checks, issues } = buildQualityChecks(quality, minSeconds, maxSeconds);
  return (
    <>
      <div className="cq-checks" role="list" aria-label="样本指标">
        {checks.map((c) => (
          <div
            key={c.key}
            role="listitem"
            className={`cq-check ${c.status}`}
            data-status={c.status}
            title={c.detail || undefined}
            aria-label={`${c.label} ${c.value} ${STATUS_TEXT[c.status]}`}
          >
            <span className="cq-check-label">{c.label}</span>
            <span className="cq-check-value">{c.value}</span>
            <span className="cq-check-state">{STATUS_TEXT[c.status]}</span>
          </div>
        ))}
      </div>
      {issues.length > 0 && (
        <div className="audio-quality-issues">
          <TriangleAlert size={14} />
          <span>
            {issues.map((issue, idx) => (
              <span key={issue}>{idx > 0 ? ' · ' : ''}{qualityIssueDetail(issue, quality, maxSeconds)}</span>
            ))}
          </span>
        </div>
      )}
    </>
  );
}
