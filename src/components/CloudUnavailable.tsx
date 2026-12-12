import { CloudOff, Loader2, RefreshCw, ShieldAlert } from 'lucide-react';
import type { CloudEngineId, CloudErrorCode, CloudServiceStatus } from '../types';
import { cloudProviderName } from '../cloud/service';

/** Shared empty state for every cloud surface that is not connected or verified. */
export function CloudUnavailable({
  provider,
  state,
  message,
  detail,
  onSettings,
  onRetry,
  compact = false,
}: {
  provider: CloudEngineId;
  state: CloudServiceStatus;
  message: string;
  detail?: string;
  code?: CloudErrorCode;
  onSettings?(): void;
  onRetry?(): void;
  compact?: boolean;
}) {
  const name = cloudProviderName(provider);
  const checking = state === 'checking';
  const error = state === 'error';
  const empty = state === 'empty';
  const title = checking
    ? `正在验证 ${name} API`
    : error
      ? `${name} 服务不可用`
      : empty
        ? `${name} 账号还没有可用音色`
        : `还没有接入 ${name} API`;
  const text = checking
    ? '验证通过后才会显示这个账号可用的音色和合成参数。'
    : empty
      ? '完成一次云端复刻，或在上方填写服务商已有的音色 ID。'
      : error
        ? message
        : '接入后才会显示这个账号可用的音色、参数和克隆入口。';

  return (
    <div className={`cloud-unavailable${compact ? ' compact' : ''}${error ? ' bad' : ''}`} role="status">
      <span className="cloud-unavailable-icon">
        {checking ? <Loader2 size={22} className="spin" /> : error ? <ShieldAlert size={22} /> : <CloudOff size={22} />}
      </span>
      <div className="cloud-unavailable-copy">
        <b>{title}</b>
        <p>{text}</p>
        {detail && <em title={detail}>{detail}</em>}
      </div>
      {!checking && (
        <div className="cloud-unavailable-actions">
          {error && onRetry && (
            <button className="cs-ghost sm" onClick={onRetry}>
              <RefreshCw size={16} />重新验证
            </button>
          )}
          {onSettings && (
            <button className="cs-tonal sm" onClick={onSettings}>
              {state === 'no-key' ? '去接入' : '检查设置'}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
