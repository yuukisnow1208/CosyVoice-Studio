import { useState } from 'react';
import {
  Play, Globe, KeyRound, Boxes, Activity, Copy, Wand2, Check, Loader2,
} from 'lucide-react';
import { useStudio } from '../store';
import type { ServiceConfig } from '../api';
import { Dropdown } from './Dropdown';
import { Switch } from './Switch';

export type SecId = 'api' | 'auth' | 'service' | 'examples' | 'metrics';

export const ALL_IDS: SecId[] = ['api', 'auth', 'service', 'examples', 'metrics'];

/** Titles and icons live here so both the console page and the panel windows
 *  stay in sync. */
export const SECTION_META: Record<SecId, { icon: typeof Globe; title: string; note?: string }> = {
  api: { icon: Globe, title: 'API 入口' },
  auth: { icon: KeyRound, title: 'API 鉴权' },
  service: { icon: Boxes, title: '服务配置' },
  examples: { icon: Play, title: '接入示例' },
  metrics: { icon: Activity, title: '运行指标' },
};

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="st-field">
      <label>{label}{hint && <em>{hint}</em>}</label>
      {children}
    </div>
  );
}

async function copy(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard unavailable */ }
}

/**
 * The form body of one 对外服务 card. Used inline in browser previews and in
 * the standalone panel window on desktop — same fields, same store actions.
 */
export function StreamSectionBody({ id, onChanged }: { id: SecId; onChanged?: () => void }) {
  const {
    lastMetrics,
    serviceConfig, setServiceConfig, localApiKey, setLocalApiKey,
    voices, currentVoiceId,
    models, health, modelSwitching, switchModel, inferEngine,
  } = useStudio();

  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editPort, setEditPort] = useState<string>('');
  const [copied, setCopied] = useState<string>('');

  const cfg = serviceConfig;

  const effectivePort = cfg?.port ?? 51701;
  const configuredPort = cfg?.configured_port ?? effectivePort;
  const portDirty = editPort !== '' && Number(editPort) !== configuredPort;

  const patch = async (p: {
    tts_enabled?: boolean; port?: number; api_key?: string;
    auth_enabled?: boolean; default_voice_id?: string;
    gen_defaults?: ServiceConfig['gen_defaults'];
  }) => {
    setSaving(true);
    await setServiceConfig(p);
    setSaving(false);
    onChanged?.();
  };

  const patchStream = (v: boolean) => {
    const gd = cfg?.gen_defaults;
    if (!gd) return;
    void patch({ gen_defaults: { ...gd, stream: v } });
  };

  const genKey = () => {
    const arr = new Uint8Array(24);
    crypto.getRandomValues(arr);
    const key = 'sk-cosy-' + Array.from(arr, (b) => b.toString(16).padStart(2, '0')).join('');
    setLocalApiKey(key);
    void patch({ api_key: key, auth_enabled: true });
  };

  const copyWithFeedback = (what: string, text: string) => {
    void copy(text);
    setCopied(what);
    setTimeout(() => setCopied((c) => (c === what ? '' : c)), 1600);
  };

  const apiUrl = cfg?.urls.lan || cfg?.urls.local || '';
  const authLine = cfg?.auth_enabled
    ? ` -H "Authorization: Bearer ${localApiKey || '<你的Key>'}"`
    : '';
  const curlExample = `curl -X POST "${apiUrl}/api/tts?voice_id=${currentVoiceId}&text=你好世界"${authLine} -o out.wav`;
  const streamExample = `curl -N -X POST "${apiUrl}/api/tts/stream?format=pcm" -H "Content-Type: application/json"${authLine} -d "{\\"voice_id\\":\\"${currentVoiceId}\\",\\"text\\":\\"你好世界\\"}" -o out.pcm`;
  const wsExample = cfg?.auth_enabled
    ? `ws://${apiUrl.replace(/^https?:\/\//, '')}/api/ws?token=${localApiKey || '<你的Key>'}`
    : `ws://${apiUrl.replace(/^https?:\/\//, '')}/api/ws`;

  if (id === 'api') {
    const gd = cfg?.gen_defaults;
    return (
      <>
        <Field label="流式输出">
          <div className="st-row">
            <Switch on={!!gd?.stream} disabled={!gd} onChange={patchStream} label="流式输出" />
            <span className="st-switch-label">{gd ? (gd.stream ? '逐句边生成边推送' : '整段一次返回') : '—'}</span>
          </div>
        </Field>
        <Field label="本机地址">
          <div className="st-row">
            <input readOnly value={cfg?.urls.local || ''} />
            <button className="cs-ghost sm" onClick={() => copyWithFeedback('local', cfg?.urls.local || '')}>
              {copied === 'local' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制</>}
            </button>
          </div>
        </Field>
        <Field label="局域网地址">
          <div className="st-row">
            <input readOnly value={cfg?.urls.lan || '（未开启）'} className={cfg?.urls.lan ? '' : 'placeholder'} />
            {cfg?.urls.lan && (
              <button className="cs-ghost sm" onClick={() => copyWithFeedback('lan', cfg.urls.lan!)}>
                {copied === 'lan' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制</>}
              </button>
            )}
          </div>
        </Field>
        <Field label="服务端口">
          <div className="st-row">
            <input
              type="number" min={1024} max={65535} aria-label="服务端口"
              value={editPort !== '' ? editPort : String(configuredPort)}
              onChange={(e) => setEditPort(e.target.value)}
            />
            <button
              className="cs-ghost sm"
              disabled={!portDirty || saving}
              onClick={async () => { await patch({ port: Number(editPort) }); setEditPort(''); }}
            >
              保存端口
            </button>
          </div>
          {(portDirty || (cfg?.restart_required && configuredPort !== effectivePort)) && (
            <span className="st-test fail">端口已保存，重启应用后生效</span>
          )}
        </Field>
      </>
    );
  }

  if (id === 'auth') {
    return (
      <>
        <div className="st-row">
          <Switch
            on={!!cfg?.auth_enabled}
            disabled={saving}
            label="启用 API Key"
            onChange={(v) => void patch({ auth_enabled: v })}
          />
          <span className="st-switch-label">
            启用 API Key · {cfg?.auth_enabled ? '所有接口须携带 Bearer Key' : '接口当前对所有人开放'}
          </span>
        </div>
        <Field label="API Key">
          <div className="st-row st-key-input">
            <input
              type={showKey ? 'text' : 'password'}
              value={localApiKey}
              onChange={(e) => setLocalApiKey(e.target.value)}
              onBlur={() => void patch({ api_key: localApiKey })}
              placeholder="未设置（启用鉴权前请先填写或生成）"
              aria-label="API Key"
            />
            <button className="cs-ghost sm" onClick={() => setShowKey(!showKey)}>{showKey ? '隐藏' : '显示'}</button>
            <button className="cs-ghost sm" disabled={!localApiKey} onClick={() => copyWithFeedback('key', localApiKey)}>
              {copied === 'key' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制</>}
            </button>
            <button className="cs-tonal sm" onClick={genKey}><Wand2 size={18} />生成随机 Key</button>
          </div>
        </Field>
      </>
    );
  }

  if (id === 'service') {
    return (
      <>
        <Field label="模型名称">
          <div className="st-row">
            {inferEngine.startsWith('ov') ? (
              <span className="st-model-fixed">OV 引擎使用固定转换权重，模型不可切换（切回 PyTorch 引擎后可选）</span>
            ) : (
              <>
                <Dropdown
                  value={health?.model || ''}
                  ariaLabel="模型名称"
                  disabled={modelSwitching}
                  options={models.filter((m) => m.size_gb > 0).map((m) => ({
                    value: m.id, label: `${m.label}（${m.size_gb} GB）`,
                  }))}
                  onChange={(v) => { void switchModel(v).then(() => onChanged?.()); }}
                />
                {modelSwitching && <Loader2 size={18} className="spin" />}
              </>
            )}
          </div>
        </Field>
        <Field label="默认音色">
          <div className="st-row">
            <Dropdown
              value={cfg?.default_voice_id || ''}
              ariaLabel="默认音色"
              options={[
                { value: '', label: '（跟随本应用当前音色）' },
                ...voices.map((v) => ({ value: v.id, label: `${v.name} · ${v.tags.join('/')}` })),
              ]}
              onChange={(v) => void patch({ default_voice_id: v })}
            />
          </div>
        </Field>
      </>
    );
  }

  if (id === 'examples') {
    return (
      <>
        <Field label="HTTP · 非流式" hint="返回 WAV">
          <pre className="st-code">{curlExample}</pre>
        </Field>
        <Field label="HTTP · 流式" hint="PCM16 chunked，响应头带采样率，format=wav 返回 WAV">
          <pre className="st-code">{streamExample}</pre>
        </Field>
        <Field label="WebSocket · 流式" hint="发 JSON {type:'tts', voice_id, text}，收二进制 PCM + done 事件，timestamps:true 附句级时间轴">
          <pre className="st-code">{wsExample}</pre>
        </Field>
        <button className="cs-ghost sm" onClick={() => copyWithFeedback('ex', curlExample + '\n' + streamExample + '\n' + wsExample)}>
          {copied === 'ex' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制示例</>}
        </button>
      </>
    );
  }

  return (
    <div className="st-metrics">
      <div className="st-metric"><span>首包延迟</span><b>{lastMetrics ? `${lastMetrics.first_ms} ms` : '—'}</b></div>
      <div className="st-metric"><span>总耗时</span><b>{lastMetrics ? `${(lastMetrics.total_ms / 1000).toFixed(1)} s` : '—'}</b></div>
      <div className="st-metric"><span>音频时长</span><b>{lastMetrics ? `${lastMetrics.duration} s` : '—'}</b></div>
      <div className="st-metric"><span>RTF</span><b>{lastMetrics?.rtf != null ? lastMetrics.rtf.toFixed(2) : '—'}</b></div>
    </div>
  );
}
