import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Loader2, Play, Globe, KeyRound, Boxes, Copy, Wand2, ChevronDown, Check, Activity,
} from 'lucide-react';
import { useStudio } from '../store';
import type { ServiceConfig } from '../api';
import { HelpTip } from './HelpTip';
import { Dropdown } from './Dropdown';
import { Collapse } from './Collapse';

type SecId = 'api' | 'auth' | 'service' | 'examples' | 'metrics';

const ALL_IDS: SecId[] = ['api', 'auth', 'service', 'examples', 'metrics'];
const MIN_COL_W = 460;   // px, below this reduce column count
const MAX_COLS = 3;
const CARD_GAP = 16;

/** Fill the columns by measured card height, not by round-robin: round-robin
 *  only balances when the cards happen to be similar, and dropping one card
 *  left a 250px hole at the bottom of the second column. */
function balance(order: SecId[], colCount: number, weights: Record<string, number>): SecId[][] {
  const cols: SecId[][] = Array.from({ length: colCount }, () => []);
  if (!order.every((id) => weights[id] > 0)) {
    order.forEach((id, i) => cols[i % colCount].push(id));
    return cols;
  }
  const used = new Array(colCount).fill(0);
  for (const id of order) {
    let target = 0;
    for (let i = 1; i < colCount; i++) if (used[i] < used[target]) target = i;
    cols[target].push(id);
    used[target] += weights[id] + CARD_GAP;
  }
  return cols;
}

/** M3 switch: 52×32 track, 16px handle that grows to 24px with a check mark. */
export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange(v: boolean): void; disabled?: boolean; label?: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      className={`cs-switch ${on ? 'on' : ''}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <span className="cs-switch-knob">{on && <Check size={14} strokeWidth={3} />}</span>
    </button>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="st-field">
      <label>{label}{hint && <em>{hint}</em>}</label>
      {children}
    </div>
  );
}

function StSec({ id, icon: Icon, title, note, extra, open, onToggle, children }: {
  id: string;
  icon: typeof Globe;
  title: string;
  note?: string;
  extra?: React.ReactNode;
  open: boolean;
  onToggle(): void;
  children: React.ReactNode;
}) {
  return (
    <section id={`st-sec-${id}`} className={`st-sec ${open ? '' : 'collapsed'}`}>
      <div className="st-sec-head" role="button" aria-expanded={open} onClick={() => onToggle()}>
        <Icon size={20} /><span>{title}</span>
        {note && <HelpTip text={note} label={`${title}：查看说明`} />}
        {extra}
        <ChevronDown size={20} className="st-sec-chevron" />
      </div>
      <Collapse open={open}>
        <div className="st-sec-body">{children}</div>
      </Collapse>
    </section>
  );
}

async function copy(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); } catch { /* clipboard unavailable */ }
}

export function StreamPage() {
  const {
    lastMetrics,
    serviceConfig, setServiceConfig, localApiKey, setLocalApiKey,
    voices, currentVoiceId,
    models, health, modelSwitching, switchModel, serverOnline, inferEngine,
  } = useStudio();

  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [restartHint, setRestartHint] = useState(false);
  const [editPort, setEditPort] = useState<string>('');
  const [copied, setCopied] = useState<string>('');

  const [colCount, setColCount] = useState(2);
  const [cardH, setCardH] = useState<Record<string, number>>({});
  const flowRef = useRef<HTMLDivElement | null>(null);

  // adaptive column count: each column stays within ~400-700px
  useEffect(() => {
    const el = flowRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const n = Math.max(1, Math.min(MAX_COLS, Math.floor(el.clientWidth / MIN_COL_W)));
      setColCount((prev) => (prev === n ? prev : n));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Cards keep their width wherever they sit, so their heights are a fair
  // weight. Re-measure when the column count changes (the widths change then).
  useLayoutEffect(() => {
    const heights: Record<string, number> = {};
    for (const el of document.querySelectorAll<HTMLElement>('.st-flow .st-sec')) {
      heights[el.id.replace('st-sec-', '')] = el.getBoundingClientRect().height;
    }
    if (Object.keys(heights).length === ALL_IDS.length) setCardH(heights);
  }, [colCount]);

  const columns = useMemo(() => balance(ALL_IDS, colCount, cardH), [colCount, cardH]);

  const cfg = serviceConfig;

  const serviceEnabled = cfg?.tts_enabled ?? true;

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
  };

  // 流式输出 shapes what external clients get when their request does not pass
  // stream explicitly. The app's own synthesis always streams (WS playback),
  // so this is an external-API concern and lives on this page, not the composer.
  const gd = cfg?.gen_defaults;
  const patchStream = (v: boolean) => {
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

  const copyWithFeedback = (id: string, text: string) => {
    void copy(text);
    setCopied(id);
    setTimeout(() => setCopied((c) => (c === id ? '' : c)), 1600);
  };

  const apiUrl = cfg?.urls.lan || cfg?.urls.local || '';
  const authLine = cfg?.auth_enabled
    ? ` -H "Authorization: Bearer ${localApiKey || '<你的Key>'}"`
    : '';
  const curlExample = `curl -X POST "${apiUrl}/api/tts?voice_id=${currentVoiceId}&text=你好世界"${authLine} -o out.wav`;
  const wsExample = cfg?.auth_enabled
    ? `ws://${apiUrl.replace(/^https?:\/\//, '')}/api/ws?token=${localApiKey || '<你的Key>'}`
    : `ws://${apiUrl.replace(/^https?:\/\//, '')}/api/ws`;

  // ---------- section bodies ----------
  const apiBody = (
    <>
      <Field label="流式输出" hint="客户端请求未显式指定 stream 参数时的默认行为；本应用自身合成始终流式">
        <div className="st-row">
          <Switch on={!!gd?.stream} disabled={!gd} onChange={patchStream} label="流式输出" />
          <span className="st-switch-label">{gd ? (gd.stream ? '逐句边生成边推送' : '整段一次返回') : '—'}</span>
        </div>
      </Field>
      <Field label="本机地址" hint="供本机其他应用调用">
        <div className="st-row">
          <input readOnly value={cfg?.urls.local || ''} />
          <button className="cs-ghost sm" onClick={() => copyWithFeedback('local', cfg?.urls.local || '')}>
            {copied === 'local' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制</>}
          </button>
        </div>
      </Field>
      <Field label="局域网地址" hint={cfg?.urls.lan ? `局域网设备可经 ${cfg.urls.lan_ip} 访问` : '在顶部「对外合成接口」开启后可用'}>
        <div className="st-row">
          <input readOnly value={cfg?.urls.lan || '（未开启）'} className={cfg?.urls.lan ? '' : 'placeholder'} />
          {cfg?.urls.lan && (
            <button className="cs-ghost sm" onClick={() => copyWithFeedback('lan', cfg.urls.lan!)}>
              {copied === 'lan' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制</>}
            </button>
          )}
        </div>
      </Field>
      <Field label="服务端口" hint="修改后需重启应用生效（1024 - 65535）">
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

  const authBody = (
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
      <Field label="API Key" hint="公网暴露时务必启用；Key 只在服务端与本地保存，请妥善保管">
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
          <button className="cs-tonal sm" onClick={genKey}><Wand2 size={18} />生成随机 Key</button>
        </div>
      </Field>
    </>
  );

  const serviceBody = (
    <>
      <Field label="模型名称" hint="全局 LLM 权重">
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
                onChange={(v) => void switchModel(v)}
              />
              {modelSwitching && <Loader2 size={18} className="spin" />}
            </>
          )}
        </div>
      </Field>
      <Field label="默认音色" hint="客户端未指定 voice_id 时使用">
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

  const examplesBody = (
    <>
      <Field label="HTTP · 非流式" hint="返回 WAV">
        <pre className="st-code">{curlExample}</pre>
      </Field>
      <Field label="WebSocket · 流式" hint="发 JSON {type:'tts', voice_id, text}，收二进制 PCM 24kHz + done 事件">
        <pre className="st-code">{wsExample}</pre>
      </Field>
      <button className="cs-ghost sm" onClick={() => copyWithFeedback('ex', curlExample + '\n' + wsExample)}>
        {copied === 'ex' ? <><Check size={18} />已复制</> : <><Copy size={18} />复制示例</>}
      </button>
    </>
  );

  const metricsBody = (
    <div className="st-metrics">
      <div className="st-metric"><span>首包延迟</span><b>{lastMetrics ? `${lastMetrics.first_ms} ms` : '—'}</b></div>
      <div className="st-metric"><span>总耗时</span><b>{lastMetrics ? `${(lastMetrics.total_ms / 1000).toFixed(1)} s` : '—'}</b></div>
      <div className="st-metric"><span>音频时长</span><b>{lastMetrics ? `${lastMetrics.duration} s` : '—'}</b></div>
      <div className="st-metric"><span>RTF</span><b>{lastMetrics?.rtf != null ? lastMetrics.rtf.toFixed(2) : '—'}</b></div>
    </div>
  );

  const bodies: Record<SecId, { icon: typeof Globe; title: string; note?: string; extra?: React.ReactNode; body: React.ReactNode }> = {
    api: { icon: Globe, title: 'API 入口', body: apiBody },
    auth: { icon: KeyRound, title: 'API 鉴权', body: authBody },
    service: { icon: Boxes, title: '服务配置', body: serviceBody },
    examples: { icon: Play, title: '接入示例', body: examplesBody },
    metrics: { icon: Activity, title: '运行指标', body: metricsBody },
  };

  const [openSecs, setOpenSecs] = useState<Record<string, boolean>>({});
  // API 入口与 API 鉴权是接线时必看的两块，默认展开；其余折叠，页面保持安静
  const defaultOpen = (id: string) => id === 'api' || id === 'auth';
  const toggleSec = (id: string) => setOpenSecs((m) => ({ ...m, [id]: !(m[id] ?? defaultOpen(id)) }));

  const card = (id: SecId) => {
    const meta = bodies[id];
    return (
      <StSec
        key={id}
        id={id}
        icon={meta.icon}
        title={meta.title}
        note={meta.note}
        extra={meta.extra}
        open={openSecs[id] ?? defaultOpen(id)}
        onToggle={() => toggleSec(id)}
      >
        {meta.body}
      </StSec>
    );
  };

  return (
    <div className="st-wrap">
      <h1 className="cs-h1">
        对外服务
        <HelpTip
          label="对外服务：查看说明"
          text="本应用就是一个 TTS 服务端：本机其他程序、局域网设备或公网客户端都可以调用这里的接口。音色与合成参数在「合成」页设定；这一页只负责把服务安全地开放出去——对外合成接口总开关、本机/局域网地址、API 鉴权、默认音色与接入示例。"
        />
      </h1>

      <div className={`st-master ${serviceEnabled ? 'running' : 'stopped'}`}>
        <span className={`st-master-dot ${serviceEnabled ? 'ok' : 'off'}`} />
        <div className="st-master-txt">
          <b>对外合成接口</b>
          <span>{serviceEnabled
            ? (serverOnline ? '开放中 · 本机与局域网设备都可以调用' : '已开放 · 等待后端连接…')
            : '已关闭外部访问 · 本应用自己的合成不受影响'}</span>
        </div>
        <Switch
          on={serviceEnabled}
          disabled={saving}
          label="对外合成接口"
          onChange={(v) => { void patch({ tts_enabled: v }); if (v) setRestartHint(true); }}
        />
      </div>
      {restartHint && serviceEnabled && (
        <p className="st-test fail">已保存 · 重启应用后局域网设备即可调用</p>
      )}

      <div className="st-flow" ref={flowRef} style={{ gridTemplateColumns: `repeat(${colCount}, minmax(0, 1fr))` }}>
        {columns.map((col, ci) => (
          <div className="st-flow-col" key={ci}>{col.map((id) => card(id))}</div>
        ))}
      </div>
    </div>
  );
}
