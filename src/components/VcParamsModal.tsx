import { Dices, Minus, Plus, RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useStudio } from '../store';
import { VC_DEFAULTS } from '../types';
import { HelpTip } from './HelpTip';

function Row({ label, value, hint, children }: {
  label: string; value: string; hint?: string; children: React.ReactNode;
}) {
  return (
    <div className="synth-param">
      <div className="synth-param-head">
        <span>{label}</span>
        {hint && <em>{hint}</em>}
        <b>{value}</b>
      </div>
      {children}
    </div>
  );
}

export function VcParamsModal({ onClose }: { onClose: () => void }) {
  const { vcParams: p, setVcParams, resetVcParams } = useStudio();
  const dirty = p.speed !== VC_DEFAULTS.speed
    || p.flowSteps !== VC_DEFAULTS.flowSteps
    || p.seed !== VC_DEFAULTS.seed;

  const nudgeSpeed = (d: number) => {
    const v = Math.min(2, Math.max(0.5, Math.round((p.speed + d) * 100) / 100));
    setVcParams({ speed: v });
  };

  return (
    <div className="ovl-mask dialog-ovl no-chain" onClick={onClose}>
      <div
        className="params-modal"
        role="dialog"
        aria-modal="true"
        aria-label="转换参数"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><SlidersHorizontal size={18} /></span>
          <b>转换参数</b>
          <HelpTip
            label="转换参数：查看说明"
            text="这些值只作用于本次语音转换。语速是波形级变速；推理步数越高音质越好但更慢；随机种子固定后，相同源语音与参数更容易得到一致的结果。"
          />
          <span className={`synth-flag ${dirty ? 'on' : ''}`}>
            {dirty ? '已调整' : '默认'}
          </span>
          <button className="cs-text sm synth-reset" disabled={!dirty} onClick={resetVcParams}>
            <RotateCcw size={16} />恢复默认
          </button>
          <button className="cs-iconbtn" aria-label="关闭" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="params-modal-body no-chain">
          <div className="synth-params">
            <Row label="语速" value={`${p.speed.toFixed(2)}×`} hint="波形级变速，1.00 为原速">
              <div className="synth-speed">
                <button className="synth-step" onClick={() => nudgeSpeed(-0.05)} aria-label="语速调慢" disabled={p.speed <= 0.5}>
                  <Minus size={16} />
                </button>
                <input
                  className="md-slider" type="range" min={0.5} max={2} step={0.05}
                  value={p.speed} aria-label="语速"
                  onChange={(e) => setVcParams({ speed: Number(e.target.value) })}
                />
                <button className="synth-step" onClick={() => nudgeSpeed(0.05)} aria-label="语速调快" disabled={p.speed >= 2}>
                  <Plus size={16} />
                </button>
              </div>
            </Row>

            <Row label="推理步数" value={String(p.flowSteps)} hint="流匹配解码步数，越高越精细">
              <input
                className="md-slider" type="range" min={4} max={20} step={1}
                value={p.flowSteps} aria-label="推理步数"
                onChange={(e) => setVcParams({ flowSteps: Number(e.target.value) })}
              />
            </Row>

            <Row
              label="随机种子"
              value={p.seed === null ? '每次随机' : String(p.seed)}
              hint="固定后相同源语音与参数更容易复现"
            >
              <div className="synth-seed">
                <input
                  className="synth-input"
                  type="number"
                  min={0}
                  max={99999999}
                  step={1}
                  value={p.seed ?? ''}
                  placeholder="留空 = 每次随机"
                  aria-label="随机种子"
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === '') { setVcParams({ seed: null }); return; }
                    const n = Math.max(0, Math.min(99999999, Math.floor(Number(v) || 0)));
                    setVcParams({ seed: n });
                  }}
                />
                <button
                  className="cs-ghost sm"
                  onClick={() => setVcParams({ seed: Math.floor(Math.random() * 1e8) })}
                >
                  <Dices size={16} />掷一个
                </button>
                {p.seed !== null && (
                  <button
                    className="cs-iconbtn sm"
                    onClick={() => setVcParams({ seed: null })}
                    aria-label="清除种子"
                    title="清除种子"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            </Row>
          </div>

          <div className="synth-param-foot">
            <span>只作用于本次转换</span>
            <span className="vc-param-foot-hint">长音频按静音切段后逐段转换</span>
          </div>
        </div>
      </div>
    </div>
  );
}
