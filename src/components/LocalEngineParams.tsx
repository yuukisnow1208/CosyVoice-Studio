import type { ReactNode } from 'react';
import { Dices, FolderOpen, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useStudio } from '../store';
import { Dropdown } from './Dropdown';
import { ModalMask } from './ModalMask';
import { ExpressionPresetRow } from './ExpressionPresetRow';
import { Switch } from './Switch';
import {
  fieldOptions, formatParamValue, providerById, providerParamDefaults, providerParamsDirty,
  providerVariantLabel,
} from '../providers';
import type { ParamField } from '../providers';
import { LOCAL_ENGINE_LABELS } from '../types';
import { useShallow } from 'zustand/react/shallow';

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
  const {
    localParams, setLocalParams, resetLocalParams, localEngines,
    synthParams, setSynthParams,
  } = useStudio(useShallow((s) => ({ localParams: s.localParams, setLocalParams: s.setLocalParams, resetLocalParams: s.resetLocalParams, localEngines: s.localEngines, synthParams: s.synthParams, setSynthParams: s.setSynthParams })));
  const defaults = providerParamDefaults(engine);
  const q = localParams[engine] || defaults;
  const info = localEngines.find((e) => e.id === engine);
  const dirty = providerParamsDirty(engine, q);

  if (!provider) return null;
  const fields = (provider.param_schema || []).filter((f) => !keys || keys.includes(f.key));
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
      </div>
      {!hideFooter && (
        <div className="synth-param-foot">
          <span>{label} · {sampleRate} Hz</span>
          <button className="cs-text sm ext-reset" disabled={!dirty} onClick={() => resetLocalParams(engine)}>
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
