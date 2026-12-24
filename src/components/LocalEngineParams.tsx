import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronDown, Dices, FolderOpen, Loader2, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import * as api from '../api';
import type { VllmCompatInfo } from '../api';
import { useStudio } from '../store';
import { Dropdown } from './Dropdown';
import { ModalMask } from './ModalMask';
import { ExpressionPresetRow } from './ExpressionPresetRow';
import { Switch } from './Switch';
import {
  fieldOptions, formatParamValue, providerById, providerExperimentalEnabled,
  providerExperimentalFields, providerFieldCostHint, providerFieldRestartRequired,
  providerParamDefaults, providerParamsDirty, providerVariantLabel,
} from '../providers';
import type { LocalProvider, ParamField } from '../providers';
import { LOCAL_ENGINE_LABELS } from '../types';
import type { LocalEngineInfo } from '../types';
import { useShallow } from 'zustand/react/shallow';

const VLLM_FIELD_KEYS = new Set(['inferenceMode', 'inference_mode']);

/** 清单 experimental 数组里声明、但尚未进入 param_schema 的实验项（如 cosyvoice dual_stream）。 */
function manifestExperimentalFields(provider: LocalProvider): ParamField[] {
  const known = new Set<string>();
  for (const f of provider.param_schema || []) {
    known.add(f.key);
    if (f.apiKey) known.add(f.apiKey);
  }
  const out: ParamField[] = [];
  for (const raw of provider.experimental || []) {
    const cap = String(raw || '');
    if (cap === 'dual_stream' && !known.has('dual_stream') && !known.has('dualStream')) {
      const supported = provider.capabilities?.dual_stream === true;
      out.push({
        key: 'dual_stream',
        label: '双流推理',
        type: 'switch',
        apiKey: 'dual_stream',
        default: false,
        experimental: true,
        costHint: supported
          ? '实验性双流推理；失败会自动回退，原因见诊断'
          : '实验性；当前清单未启用双流能力，开启后不会走独立请求路径，失败或忽略原因见诊断',
      });
    }
  }
  return out;
}

function hasOwn(obj: Record<string, any>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function Row({ label, value, children }: {
  label: string; value: string; children: ReactNode;
}) {
  return (
    <div className="synth-param">
      <div className="synth-param-head">
        <span>{label}</span>
        <b>{value}</b>
      </div>
      {children}
    </div>
  );
}

function SeedRow() {
  const { synthParams, setSynthParams } = useStudio(useShallow((s) => ({ synthParams: s.synthParams, setSynthParams: s.setSynthParams })));
  const seed = synthParams.seed;
  return (
    <>
      <Row
        label="随机种子"
        value={seed === null ? '每次随机' : String(seed)}
      >
        <div className="synth-seed">
          <input
            className="synth-input"
            type="number"
            min={0}
            max={99999999}
            step={1}
            value={seed ?? ''}
            placeholder="留空 = 每次随机"
            aria-label="随机种子"
            onChange={(e) => {
              const v = e.target.value;
              if (v === '') { setSynthParams({ seed: null }); return; }
              const n = Math.max(0, Math.min(99999999, Math.floor(Number(v) || 0)));
              setSynthParams({ seed: n });
            }}
          />
          <button
            className="cs-ghost sm"
            onClick={() => setSynthParams({ seed: Math.floor(Math.random() * 1e8) })}
          >
            <Dices size={16} />掷一个
          </button>
          {seed !== null && (
            <button
              className="cs-iconbtn sm"
              onClick={() => setSynthParams({ seed: null })}
              aria-label="清除种子"
              title="清除种子"
            >
              <X size={16} />
            </button>
          )}
        </div>
      </Row>
      <div className="synth-adv-switch">
        <Switch
          on={synthParams.fixedSentenceSeed}
          onChange={(v) => setSynthParams({ fixedSentenceSeed: v })}
          label="固定分句种子"
        />
        <span><b>固定分句种子</b></span>
      </div>
    </>
  );
}

function formatDisplay(field: ParamField, value: any, providerId: string): string {
  if (field.type === 'number' || field.type === 'slider') {
    if (value === null || value === undefined) return '模型默认';
    const n = Number(value);
    if (!Number.isFinite(n)) return '模型默认';
    if (field.format === 'times') return `${n.toFixed(2)}×`;
    if (field.format === 'fixed2') return n.toFixed(2);
    if (field.format === 'ms') return `${Math.round(n)} ms`;
    return String(n);
  }
  return formatParamValue(field, value, providerId);
}

export function SchemaPanel({ engine, keys, hideFooter, showLongText }: {
  engine: string;
  keys?: string[];
  hideFooter?: boolean;
  showLongText?: boolean;
}) {
  const provider = providerById(engine);
  const needsVllmCheck = engine === 'index25' && (!keys || keys.includes('inferenceMode'));
  const {
    localParams, setLocalParams, resetLocalParams, localEngines,
    synthParams, setSynthParams, serverOnline, refreshLocalEngines,
  } = useStudio(useShallow((s) => ({
    localParams: s.localParams, setLocalParams: s.setLocalParams, resetLocalParams: s.resetLocalParams,
    localEngines: s.localEngines, synthParams: s.synthParams, setSynthParams: s.setSynthParams,
    serverOnline: s.serverOnline, refreshLocalEngines: s.refreshLocalEngines,
  })));
  const [expOpen, setExpOpen] = useState(false);
  const [vllmInfo, setVllmInfo] = useState<VllmCompatInfo | null>(null);
  const [vllmLoading, setVllmLoading] = useState(false);
  const [vllmError, setVllmError] = useState('');
  const [restartPending, setRestartPending] = useState<Record<string, any>>({});
  const [restartBusy, setRestartBusy] = useState<Record<string, boolean>>({});
  const [restartNotice, setRestartNotice] = useState<Record<string, { kind: 'ok' | 'error'; text: string }>>({});
  const [syntheticVals, setSyntheticVals] = useState<Record<string, any>>({});
  const defaults = providerParamDefaults(engine);
  const q = localParams[engine] || defaults;
  const info = localEngines.find((e) => e.id === engine);
  const dirty = providerParamsDirty(engine, q);
  const engineVllm = (info as (LocalEngineInfo & { vllm?: VllmCompatInfo }) | undefined)?.vllm;
  const vllmFromEngine = engineVllm && Object.keys(engineVllm).length > 0 ? engineVllm : null;

  useEffect(() => {
    setExpOpen(false);
    setRestartPending({});
    setRestartBusy({});
    setRestartNotice({});
    setSyntheticVals({});
  }, [engine]);

  useEffect(() => {
    if (!needsVllmCheck) {
      setVllmInfo(null);
      setVllmLoading(false);
      setVllmError('');
      return;
    }
    let cancelled = false;
    setVllmError('');
    if (!serverOnline) {
      setVllmLoading(false);
      if (vllmFromEngine) setVllmInfo(vllmFromEngine);
      else {
        setVllmInfo(null);
        setVllmError('推理服务离线，无法检测 vLLM');
      }
      return () => { cancelled = true; };
    }
    setVllmLoading(true);
    void api.getDiagnostics()
      .then((payload) => {
        if (cancelled) return;
        const detected = payload?.index25_vllm;
        if (detected && typeof detected === 'object' && Object.keys(detected).length > 0) setVllmInfo(detected);
        else setVllmInfo(null);
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (vllmFromEngine) {
          setVllmInfo(vllmFromEngine);
          setVllmError('');
        } else {
          setVllmInfo(null);
          setVllmError(e instanceof Error ? e.message : '无法读取 vLLM 检测结果');
        }
      })
      .finally(() => { if (!cancelled) setVllmLoading(false); });
    return () => { cancelled = true; };
    // 仅在引擎或后端在线状态变化时重新探测，避免 localEngines 刷新触发重复请求
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [engine, serverOnline, needsVllmCheck]);

  if (!provider) return null;
  const fields = (provider.param_schema || []).filter((f) => f.experimental !== true && (!keys || keys.includes(f.key)));
  const schemaKeys = new Set((provider.param_schema || []).map((f) => f.key));
  const baseExp = providerExperimentalFields(engine).filter((f) => f.experimental === true);
  const seenExp = new Set(baseExp.flatMap((f) => [f.key, ...(f.apiKey ? [f.apiKey] : [])]));
  const manifestExp = manifestExperimentalFields(provider).filter(
    (f) => !seenExp.has(f.key) && !(f.apiKey && seenExp.has(f.apiKey)),
  );
  const expFields = [...baseExp, ...manifestExp].filter(
    (f) => !keys || keys.includes(f.key) || (!!f.apiKey && keys.includes(f.apiKey)),
  );
  const syntheticKeys = new Set(expFields.filter((f) => !schemaKeys.has(f.key)).map((f) => f.key));
  const shownVllm = vllmInfo || vllmFromEngine;
  const emotionFields = fields.filter((f) => f.type === 'emotion_vector');
  const audioField = fields.find((f) => f.type === 'audio_file');
  const textField = fields.find((f) => f.type === 'emotion_text');
  const vecField = emotionFields[0];
  const vec = vecField && Array.isArray(q[vecField.key]) ? q[vecField.key] : [];
  const hasVector = vec.some((v: number) => v > 0);
  const hasAudio = !!audioField && !!String(q[audioField.key] || '').trim();
  const emoTextOn = !!textField && !!q[textField.switchKey || ''] && !!String(q[textField.key] || '').trim();
  const disabledByWarning = fields.find((f) => f.disabledByWarning === 'qwen_emo_missing');
  const qwenKnownOff = !!disabledByWarning && info?.qwen_emo === false;

  const fieldRestart = (f: ParamField) => providerFieldRestartRequired(engine, f.key) || f.restartRequired === true;
  const fieldHint = (f: ParamField) => {
    const helper = providerFieldCostHint(engine, f.key);
    if (helper) return helper;
    return [f.costHint, f.vramHint].filter(Boolean).join(' · ');
  };

  const expDisplay = (f: ParamField, value: any): string => {
    if (f.type === 'switch') return value ? '开启' : '关闭';
    if (f.type === 'select') {
      const hit = fieldOptions(provider, f).find((o) => o.value === String(value ?? ''));
      if (hit) return hit.label;
    }
    return formatDisplay(f, value, engine);
  };

  const expValue = (f: ParamField): any => {
    if (fieldRestart(f) && hasOwn(restartPending, f.key)) return restartPending[f.key];
    if (hasOwn(q, f.key)) return q[f.key];
    if (hasOwn(syntheticVals, f.key)) return syntheticVals[f.key];
    return f.default;
  };

  const setExpValue = (f: ParamField, value: any) => {
    if (fieldRestart(f)) {
      const applied = hasOwn(q, f.key) ? q[f.key] : f.default;
      setRestartNotice((m) => {
        if (!hasOwn(m, f.key)) return m;
        const n = { ...m };
        delete n[f.key];
        return n;
      });
      setRestartPending((m) => {
        const n = { ...m };
        if (value === applied) delete n[f.key];
        else n[f.key] = value;
        return n;
      });
      return;
    }
    if (syntheticKeys.has(f.key)) setSyntheticVals((m) => ({ ...m, [f.key]: value }));
    setLocalParams(engine, { [f.key]: value });
  };

  const applyEngineOption = async (f: ParamField) => {
    if (!hasOwn(restartPending, f.key)) return;
    const desired = restartPending[f.key];
    if (!serverOnline) {
      setRestartNotice((m) => ({
        ...m,
        [f.key]: { kind: 'error', text: '推理服务离线，未应用；请先启动后端再重试' },
      }));
      return;
    }
    const optKey = f.apiKey || f.key;
    setRestartBusy((m) => ({ ...m, [f.key]: true }));
    setRestartNotice((m) => {
      if (!hasOwn(m, f.key)) return m;
      const n = { ...m };
      delete n[f.key];
      return n;
    });
    try {
      const res = await api.setEngineOption(engine, optKey, desired);
      if (!res || res.ok === false) throw new Error(res?.note || '后端未确认选项已应用');
      setLocalParams(engine, { [f.key]: desired });
      setRestartPending((m) => {
        if (!hasOwn(m, f.key)) return m;
        const n = { ...m };
        delete n[f.key];
        return n;
      });
      const parts: string[] = [];
      if (res.restarted) {
        parts.push(typeof res.restart_secs === 'number' ? `推理服务已重启（${res.restart_secs}s）` : '推理服务已重启');
      } else if (res.note) {
        parts.push(res.note);
      } else {
        parts.push('已写入选项，下次启动推理服务时生效');
      }
      if (res.restarted && res.note) parts.push(res.note);
      if (res.restart_required) parts.push('仍需重启推理服务');
      setRestartNotice((m) => ({ ...m, [f.key]: { kind: 'ok', text: `已应用：${parts.join(' · ')}` } }));
      void refreshLocalEngines();
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : '未知错误';
      setRestartNotice((m) => ({ ...m, [f.key]: { kind: 'error', text: `应用失败（未生效）：${msg}` } }));
    } finally {
      setRestartBusy((m) => ({ ...m, [f.key]: false }));
    }
  };

  const renderVllmNote = (value: any) => {
    if (engine !== 'index25') return null;
    if (vllmLoading && !shownVllm) {
      return (
        <div className="set-note" style={{ padding: 0, marginTop: 8 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Loader2 size={14} className="spin" />正在检测 vLLM…
          </span>
        </div>
      );
    }
    if (shownVllm) {
      return (
        <div className="set-note" style={{ padding: 0, marginTop: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className={`cs-dot ${shownVllm.available ? 'cs-dot-ok' : 'cs-dot-bad'}`} />
            <span>vLLM {shownVllm.available ? '可用' : '不可用'}{shownVllm.version ? ` · 版本 ${shownVllm.version}` : ''}</span>
          </div>
          <div>已安装：{shownVllm.installed ? '是' : '否'} · 兼容：{shownVllm.compatible ? '是' : '否'} · 可用：{shownVllm.available ? '是' : '否'}</div>
          {shownVllm.reason && (
            <div style={{ color: shownVllm.available ? undefined : 'var(--md-error)' }}>原因：{shownVllm.reason}</div>
          )}
          {!shownVllm.available && (
            <div>
              可保持默认推理；不会自动切换到 vLLM{String(value ?? 'default') === 'vllm' ? '；已选 vLLM 时运行期会自动回退默认推理。' : '。'}
            </div>
          )}
        </div>
      );
    }
    if (vllmError) {
      return (
        <div className="set-note" style={{ padding: 0, marginTop: 8, color: 'var(--md-warning)' }}>
          vLLM 状态未知：{vllmError}
        </div>
      );
    }
    return null;
  };

  const renderExperimentalField = (f: ParamField) => {
    const value = expValue(f);
    const hint = fieldHint(f);
    const restart = fieldRestart(f);
    const busy = !!restartBusy[f.key];
    const pending = restart && hasOwn(restartPending, f.key);
    const notice = restartNotice[f.key];
    const set = (v: any) => setExpValue(f, v);
    const isVllm = VLLM_FIELD_KEYS.has(f.key) || VLLM_FIELD_KEYS.has(f.apiKey || '');
    let control: ReactNode = null;

    if (f.type === 'select') {
      control = (
        <Dropdown
          value={String(value ?? f.default ?? '')}
          ariaLabel={f.label}
          disabled={busy}
          options={fieldOptions(provider, f)}
          onChange={set}
        />
      );
    } else if (f.type === 'slider') {
      control = (
        <input
          className="md-slider" type="range"
          min={f.min ?? 0} max={f.max ?? 1} step={f.step ?? 0.05}
          value={Number(value ?? f.default ?? 0)}
          disabled={busy}
          aria-label={f.label}
          onChange={(e) => set(Number(e.target.value))}
        />
      );
    } else if (f.type === 'number') {
      const min = f.min ?? 0;
      const max = f.max ?? Number.MAX_SAFE_INTEGER;
      const step = f.step ?? 1;
      const decimals = String(step).split('.')[1]?.length || 0;
      control = (
        <input
          className="synth-input ext-num" type="number"
          min={f.min} max={f.max} step={step}
          value={value ?? ''}
          disabled={busy}
          placeholder={f.placeholder || '默认'}
          aria-label={f.label}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === '') { set(f.nullable ? null : (f.default ?? min)); return; }
            const n = Number(raw);
            if (!Number.isFinite(n)) return;
            const scale = 10 ** Math.min(6, decimals);
            set(Math.min(max, Math.max(min, Math.round(n * scale) / scale)));
          }}
        />
      );
    } else if (f.type === 'textarea') {
      control = (
        <textarea
          className="synth-input ext-textarea" rows={2}
          maxLength={f.maxLength || 300}
          value={String(value ?? '')}
          disabled={busy}
          placeholder={f.placeholder || ''}
          aria-label={f.label}
          onChange={(e) => set(e.target.value)}
        />
      );
    } else if (f.type !== 'switch') {
      control = (
        <input
          className="synth-input" type="text"
          value={String(value ?? '')}
          disabled={busy}
          placeholder={f.placeholder || ''}
          aria-label={f.label}
          onChange={(e) => set(e.target.value)}
        />
      );
    }

    const footer = (
      <>
        {isVllm && renderVllmNote(value)}
        {restart && pending && (
          <div className="set-note" style={{ padding: 0, marginTop: 8 }}>
            <div>已改为「{expDisplay(f, restartPending[f.key])}」，需重启推理服务后生效，不会在下一次合成自动生效。</div>
            <div className="synth-seed" style={{ marginTop: 8 }}>
              <button
                className="cs-primary sm"
                disabled={busy}
                onClick={() => void applyEngineOption(f)}
              >
                {busy ? (<><Loader2 size={16} className="spin" />正在应用并重启…</>) : '应用并重启推理服务'}
              </button>
            </div>
          </div>
        )}
        {notice && (
          <div
            className="set-note"
            style={{
              padding: 0, marginTop: 8,
              color: notice.kind === 'error' ? 'var(--md-error)' : 'var(--md-success)',
            }}
          >
            {notice.text}
          </div>
        )}
      </>
    );

    if (f.type === 'switch') {
      return (
        <div key={f.key}>
          <div className="synth-adv-switch">
            <Switch on={!!value} onChange={set} disabled={busy} label={f.label} />
            <span>
              <b>{f.label}</b>
              {hint && <em>{hint}</em>}
              {restart && <em style={{ color: 'var(--md-warning)' }}>需重启推理服务</em>}
            </span>
          </div>
          {footer}
        </div>
      );
    }

    return (
      <div className="synth-param" key={f.key}>
        <div className="synth-param-head">
          <span>{f.label}</span>
          {restart && <em style={{ color: 'var(--md-warning)' }}>需重启推理服务</em>}
          <b>{expDisplay(f, value)}</b>
        </div>
        {control}
        {hint && <div className="set-note" style={{ padding: 0, marginTop: 6 }}>{hint}</div>}
        {footer}
      </div>
    );
  };

  const expEnabled = providerExperimentalEnabled(engine, q) || expFields.some((f) => {
    if (!syntheticKeys.has(f.key) && !fieldRestart(f)) return false;
    const v = expValue(f);
    return f.type === 'switch' ? v === true : (v !== undefined && v !== f.default);
  });
  const pendingLabels = expFields.filter((f) => fieldRestart(f) && hasOwn(restartPending, f.key)).map((f) => f.label);
  const expSummary = `${expEnabled ? '已启用' : '默认关闭'}${pendingLabels.length ? ` · ${pendingLabels.join('、')}待应用` : ''}`;

  const renderField = (f: ParamField) => {
    if (f.source === 'synth') {
      if (f.type === 'seed' || f.key === 'seed') return <SeedRow key={f.key} />;
      if (f.type === 'switch' && f.key === 'textFrontend') {
        return (
          <div className="synth-adv-switch" key={f.key}>
            <Switch
              on={synthParams.textFrontend}
              onChange={(v) => setSynthParams({ textFrontend: v })}
              label={f.label}
            />
            <span><b>{f.label}</b></span>
          </div>
        );
      }
      if (f.type === 'slider' && (f.synthKey === 'speed' || f.key === 'speed')) {
        return (
          <Row key={f.key} label={f.label} value={`${synthParams.speed.toFixed(2)}×`}>
            <input
              className="md-slider" type="range"
              min={f.min ?? 0.5} max={f.max ?? 2} step={f.step ?? 0.05}
              value={synthParams.speed} aria-label={f.label}
              onChange={(e) => setSynthParams({ speed: Number(e.target.value) })}
            />
          </Row>
        );
      }
      return null;
    }

    if (f.type === 'select') {
      return (
        <Row key={f.key} label={f.label} value={formatDisplay(f, q[f.key], engine)}>
          <Dropdown
            value={q[f.key]}
            ariaLabel={f.label}
            options={fieldOptions(provider, f)}
            onChange={(v) => setLocalParams(engine, { [f.key]: v })}
          />
        </Row>
      );
    }

    if (f.type === 'switch') {
      return (
        <div className="synth-adv-switch" key={f.key}>
          <Switch
            on={!!q[f.key]}
            onChange={(v) => setLocalParams(engine, { [f.key]: v })}
            label={f.label}
          />
          <span><b>{f.label}</b></span>
        </div>
      );
    }

    if (f.type === 'textarea') {
      const disabled = !!f.disabledByField && (f.disabledByValues || []).includes(String(q[f.disabledByField] ?? ''));
      return (
        <div className="synth-param" key={f.key}>
          <div className="synth-param-head">
            <span>{f.label}</span>
            <b>{disabled ? '当前模式不使用' : `${String(q[f.key] || '').length}/${f.maxLength || 200}`}</b>
          </div>
          <textarea
            className="synth-input ext-textarea"
            rows={2}
            maxLength={f.maxLength || 200}
            value={q[f.key] || ''}
            disabled={disabled}
            placeholder={f.placeholder || ''}
            aria-label={f.label}
            onChange={(e) => setLocalParams(engine, { [f.key]: e.target.value })}
          />
        </div>
      );
    }

    if (f.type === 'audio_files') {
      const list = Array.isArray(q[f.key]) ? (q[f.key] as string[]) : [];
      const bridge = window.studio?.engines;
      const pick = async () => {
        if (!bridge) return;
        const res = await bridge.pickPath('file', f.label);
        if (!res.picked || !res.path || list.includes(res.path) || list.length >= 5) return;
        setLocalParams(engine, { [f.key]: [...list, res.path] });
      };
      return (
        <div className="synth-param" key={f.key}>
          <div className="synth-param-head">
            <span>{f.label}</span>
            <b>{list.length ? `${list.length} 个` : '未选择'}</b>
          </div>
          {list.length > 0 && (
            <div className="ext-file-list">
              {list.map((cur, i) => (
                <div className="ext-file-row" key={`${cur}-${i}`}>
                  <span title={cur}>{cur.split(/[\\/]/).pop() || cur}</span>
                  <button
                    className="cs-iconbtn sm"
                    aria-label="移除参考音频"
                    title="移除"
                    onClick={() => setLocalParams(engine, { [f.key]: list.filter((_, idx) => idx !== i) })}
                  >
                    <X size={16} />
                  </button>
                </div>
              ))}
            </div>
          )}
          <div className="synth-seed">
            {bridge ? (
              <button className="cs-ghost sm" disabled={list.length >= 5} onClick={() => void pick()}>
                <FolderOpen size={16} />添加音频
              </button>
            ) : null}
          </div>
        </div>
      );
    }

    if (f.type === 'audio_file') {
      const off = hasVector || emoTextOn;
      const cur = String(q[f.key] || '');
      const name = cur ? cur.split(/[\\/]/).pop() || cur : '';
      const pick = async () => {
        const bridge = window.studio?.engines;
        if (!bridge) return;
        const res = await bridge.pickPath('file', f.label);
        if (!res.picked || !res.path) return;
        const patch: Record<string, any> = { [f.key]: res.path };
        if (vecField) patch[vecField.key] = Array.from({ length: (vecField.emotions?.length || 8) }, () => 0);
        if (textField) {
          if (textField.switchKey) patch[textField.switchKey] = false;
          patch[textField.key] = '';
        }
        setLocalParams(engine, patch);
      };
      return (
        <div className="synth-param" key={f.key}>
          <div className="synth-param-head">
            <span>{f.label}</span>
            <b>{off ? (hasVector ? '已设置情感向量' : '已启用情感文本') : (name || '未选择')}</b>
          </div>
          <div className="synth-seed">
            {window.studio?.engines ? (
              <button className="cs-ghost sm" disabled={off} onClick={() => void pick()}>
                <FolderOpen size={16} />{cur ? '更换' : '选择文件'}
              </button>
            ) : (
              <input
                className="synth-input"
                value={cur}
                disabled={off}
                placeholder={f.placeholder || ''}
                aria-label={f.label}
                onChange={(e) => setLocalParams(engine, { [f.key]: e.target.value })}
              />
            )}
            {cur && !off && (
              <button
                className="cs-iconbtn sm"
                onClick={() => setLocalParams(engine, { [f.key]: '' })}
                aria-label="清除情感参考音频"
                title="清除"
              >
                <X size={16} />
              </button>
            )}
          </div>
        </div>
      );
    }

    if (f.type === 'slider') {
      return (
        <Row key={f.key} label={f.label} value={formatDisplay(f, q[f.key], engine)}>
          <input
            className="md-slider" type="range"
            min={f.min ?? 0} max={f.max ?? 1} step={f.step ?? 0.05}
            value={Number(q[f.key] ?? f.default ?? 0)}
            aria-label={f.label}
            onChange={(e) => setLocalParams(engine, { [f.key]: Number(e.target.value) })}
          />
        </Row>
      );
    }

    if (f.type === 'number') {
      const min = f.min ?? 0;
      const max = f.max ?? Number.MAX_SAFE_INTEGER;
      const step = f.step ?? 1;
      const decimals = String(step).split('.')[1]?.length || 0;
      return (
        <Row key={f.key} label={f.label} value={formatDisplay(f, q[f.key], engine)}>
          <input
            className="synth-input ext-num"
            type="number"
            min={min}
            max={f.max}
            step={step}
            value={q[f.key] ?? ''}
            placeholder={f.placeholder || '默认'}
            aria-label={f.label}
            onChange={(e) => {
              const raw = e.target.value;
              if (raw === '') {
                if (f.nullable) { setLocalParams(engine, { [f.key]: null }); return; }
                setLocalParams(engine, { [f.key]: f.default ?? min });
                return;
              }
              const n = Number(raw);
              if (!Number.isFinite(n)) return;
              const scale = 10 ** Math.min(6, decimals);
              const clamped = Math.min(max, Math.max(min, Math.round(n * scale) / scale));
              setLocalParams(engine, { [f.key]: clamped });
            }}
          />
        </Row>
      );
    }

    if (f.type === 'emotion_vector') {
      const vec: number[] = Array.isArray(q[f.key]) ? q[f.key] : (f.default || []);
      const hasVector = vec.some((v) => v > 0);
      const emotions = f.emotions || [];
      return (
        <div className="synth-param" key={f.key}>
          <div className="synth-param-head">
            <span>{f.label}</span>
            <b>{hasAudio ? '已设置情感音频' : hasVector ? '已设置' : '未设置'}</b>
          </div>
          <div className="ext-emo-grid">
            {emotions.map((emo, i) => (
              <div className="ext-emo-row" key={emo.key}>
                <span>{emo.label}</span>
                <input
                  className="md-slider" type="range" min={0} max={1} step={0.05}
                  value={vec[i] ?? 0}
                  disabled={hasAudio}
                  aria-label={`${f.label} · ${emo.label}`}
                  onChange={(e) => {
                    const next = [...vec];
                    next[i] = Number(e.target.value);
                    const patch: Record<string, any> = { [f.key]: next };
                    if (textField && textField.switchKey) patch[textField.switchKey] = false;
                    setLocalParams(engine, patch);
                  }}
                />
                <b>{(vec[i] ?? 0).toFixed(2)}</b>
              </div>
            ))}
          </div>
          {hasVector && !hasAudio && f.clearLabel && (
            <div className="ext-param-actions">
              <button
                className="cs-text sm"
                onClick={() => setLocalParams(engine, { [f.key]: Array.from({ length: emotions.length || 8 }, () => 0) })}
              >
                {f.clearLabel}
              </button>
            </div>
          )}
        </div>
      );
    }

    if (f.type === 'emotion_text') {
      const off = hasVector || hasAudio || qwenKnownOff;
      return (
        <div className="synth-param" key={f.key}>
          <div className="synth-adv-switch ext-emo-switch">
            <Switch
              on={!!q[f.switchKey || ''] && !off}
              onChange={(v) => f.switchKey && setLocalParams(engine, { [f.switchKey]: v })}
              disabled={off}
              label={f.label}
            />
            <span>
              <b>{f.label}</b>
              {off && (
                <em>{hasAudio ? '已设置情感音频' : hasVector ? '已设置情感向量' : (disabledByWarning && '引擎未加载 Qwen 情感模型')}</em>
              )}
            </span>
          </div>
          <input
            className="synth-input ext-emo-input"
            type="text"
            maxLength={f.maxLength || 300}
            value={q[f.key] || ''}
            disabled={off || !q[f.switchKey || '']}
            placeholder={f.placeholder || ''}
            aria-label={f.label}
            onChange={(e) => setLocalParams(engine, { [f.key]: e.target.value })}
          />
        </div>
      );
    }

    if (f.type === 'variant') {
      const variant = info?.variant || q[f.key] || provider.default_variant || '';
      return (
        <div className="synth-param ext-variant-row" key={f.key}>
          <div className="synth-param-head">
            <span>{f.label}</span>
            <b>{providerVariantLabel(engine, variant)}</b>
          </div>
        </div>
      );
    }

    return null;
  };

  const label = provider.name || LOCAL_ENGINE_LABELS[engine] || engine;
  const sampleRate = Number(provider.sample_rate) || 24000;
  const hasUnapplied = Object.keys(restartPending).length > 0 || Object.keys(syntheticVals).length > 0;
  const anyRestartBusy = Object.values(restartBusy).some(Boolean);
  const resetAll = () => {
    if (anyRestartBusy) return;
    setRestartPending({});
    setRestartBusy({});
    setRestartNotice({});
    setSyntheticVals({});
    resetLocalParams(engine);
  };
  return (
    <>
      <div className="synth-params">
        {showLongText && engine === 'voxcpm' && (
          <>
            <Row label="切分长度" value={`${synthParams.sentMinLen} 字`}>
              <input
                className="md-slider" type="range" min={6} max={60} step={2}
                value={synthParams.sentMinLen} aria-label="切分长度"
                onChange={(e) => setSynthParams({ sentMinLen: Number(e.target.value) })}
              />
            </Row>
            <Row
              label="句间停顿"
              value={synthParams.sentencePause > 0 ? `${synthParams.sentencePause.toFixed(2)} s` : '自动'}
            >
              <input
                className="md-slider" type="range" min={0} max={2} step={0.05}
                value={synthParams.sentencePause} aria-label="句间停顿"
                onChange={(e) => setSynthParams({ sentencePause: Number(e.target.value) })}
              />
            </Row>
          </>
        )}
        {fields.map(renderField)}
        {expFields.length > 0 && (
          <>
            <button
              className={`synth-disclose ${expOpen ? 'open' : ''}`}
              aria-expanded={expOpen}
              onClick={() => setExpOpen((v) => !v)}
            >
              <span>实验性</span>
              <em>{expFields.length} 项 · {expSummary}</em>
              <ChevronDown size={18} className="synth-disclose-chevron" />
            </button>
            {expOpen && (
              <div className="synth-adv">
                {engine === 'gsv5' && (
                  <div className="set-note" style={{ padding: 0, marginTop: 0 }}>
                    实验性开关默认关闭；失败会自动回退，回退原因见「诊断」。
                  </div>
                )}
                {expFields.map(renderExperimentalField)}
              </div>
            )}
          </>
        )}
      </div>
      {!hideFooter && (
        <div className="synth-param-foot">
          <span>{label} · {sampleRate} Hz</span>
          <button className="cs-text sm ext-reset" disabled={(!dirty && !hasUnapplied) || anyRestartBusy} onClick={resetAll}>
            <RotateCcw size={16} />恢复默认
          </button>
        </div>
      )}
    </>
  );
}

/** 本地引擎的合成参数弹窗，按引擎清单的 param_schema 渲染。 */
export function LocalEngineParamsModal({ engine, onClose }: {
  engine: string;
  onClose(): void;
}) {
  const label = providerById(engine)?.name || LOCAL_ENGINE_LABELS[engine] || engine;
  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={onClose} onClick={onClose}>
      <div
        className="params-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${label} 参数`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
          <b>{label} 参数</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        <div className="params-modal-body no-chain">
          <ExpressionPresetRow />
          <SchemaPanel engine={engine} showLongText />
        </div>
      </div>
    </ModalMask>
  );
}
