import { useEffect } from 'react';
import { AlertTriangle, Check, Layers, Loader2, RotateCcw, X } from 'lucide-react';
import { useStudio } from '../store';
import { providerById, providerVariantLabel } from '../providers';
import { ModalMask } from './ModalMask';
import type { TrainingAsset, ActiveAssetInfo } from '../api';
import { useShallow } from 'zustand/react/shallow';

type ModalEngine = 'cosyvoice' | 'gsv5' | 'voxcpm';

const MODAL_TITLES: Record<ModalEngine, string> = {
  cosyvoice: 'CosyVoice3',
  gsv5: 'GPT-SoVITS V5',
  voxcpm: 'VoxCPM2',
};

const TARGET_LABEL: Record<string, string> = {
  llm: 'LLM',
  flow: 'Flow',
  hifigan: 'HiFi-GAN',
  gpt: 'GPT',
  sovits: 'SoVITS',
  lora: 'LoRA',
};

const BASE_NOTE: Record<ModalEngine, string> = {
  cosyvoice: '恢复 Base 原始权重、Flow 与 HiFi-GAN',
  gsv5: '清除训练权重，保留当前底模',
  voxcpm: '清除 LoRA 权重',
};

function fmtDate(ts?: number): string {
  if (!ts) return '';
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function assetTargets(asset: TrainingAsset): string[] {
  const raw = Array.isArray(asset.targets) && asset.targets.length
    ? asset.targets
    : Object.keys(asset.files || {});
  return raw.filter((t) => t in TARGET_LABEL);
}

function targetText(targets?: string[]): string {
  return (targets || []).map((t) => TARGET_LABEL[t] || t).filter(Boolean).join(' / ');
}

function activeText(active?: ActiveAssetInfo): string {
  if (!active) return '';
  if (active.kind === 'base') return active.name || '原始权重';
  if (active.kind === 'custom') return active.name || '自定义权重';
  const name = active.name || active.asset_id || '';
  if (active.kind === 'partial') return `${name}（部分）`;
  return name;
}

function assetSubtitle(asset: TrainingAsset, engine: ModalEngine): string {
  const bits: string[] = [];
  if (engine === 'gsv5' && asset.variant) bits.push(providerVariantLabel(engine, asset.variant));
  const targets = targetText(assetTargets(asset));
  if (targets) bits.push(targets);
  const when = fmtDate(asset.finished_at || asset.created_at);
  if (when) bits.push(when);
  return bits.join(' · ');
}

function modelTitle(engine: ModalEngine, key: string): string {
  if (engine === 'cosyvoice') {
    if (key === 'llm.rl.pt') return 'RL（推荐）';
    if (key === 'llm.pt') return 'Base 基础版';
  }
  if (engine === 'gsv5' && key) return providerVariantLabel(engine, key);
  if (engine === 'voxcpm') return '固定模型';
  return key;
}

export function TrainedAssetModal() {
  const {
    weightModalEngine, closeWeightModal, trainingAssets, trainingAssetActive,
    trainingAssetModelKey, weightSwitching, weightError, localEngineSaving,
    localEngine, serverOnline, inferEngine, activateTrainingAsset, refreshTrainingAssets,
  } = useStudio(useShallow((s) => ({ weightModalEngine: s.weightModalEngine, closeWeightModal: s.closeWeightModal, trainingAssets: s.trainingAssets, trainingAssetActive: s.trainingAssetActive, trainingAssetModelKey: s.trainingAssetModelKey, weightSwitching: s.weightSwitching, weightError: s.weightError, localEngineSaving: s.localEngineSaving, localEngine: s.localEngine, serverOnline: s.serverOnline, inferEngine: s.inferEngine, activateTrainingAsset: s.activateTrainingAsset, refreshTrainingAssets: s.refreshTrainingAssets })));
  const engine = weightModalEngine as ModalEngine;
  const validEngine = engine === 'cosyvoice' || engine === 'gsv5' || engine === 'voxcpm';

  useEffect(() => {
    if (weightModalEngine && validEngine) void refreshTrainingAssets(engine);
  }, [weightModalEngine, engine, validEngine, refreshTrainingAssets]);

  if (!validEngine) return null;

  const currentKey = trainingAssetModelKey[engine] || '';
  const assets = (trainingAssets[engine] || []).filter((asset) => {
    if (asset.compatible === false) return false;
    const key = asset.model_key || '';
    return !currentKey || !key || key === currentKey;
  });
  const active = trainingAssetActive[engine];
  const busy = !!weightSwitching || localEngineSaving;
  const switchingThis = weightSwitching === engine;
  const ovLocked = engine === 'cosyvoice' && inferEngine.startsWith('ov');
  const disabled = !serverOnline || busy || ovLocked || localEngine !== engine;
  const errorText = weightError || '';
  const label = providerById(engine)?.name || MODAL_TITLES[engine];
  const modelName = modelTitle(engine, currentKey);
  const baseNote = engine === 'cosyvoice' && currentKey === 'llm.rl.pt'
    ? '保持 RL 原始权重，恢复 Flow 与 HiFi-GAN'
    : BASE_NOTE[engine];

  const pick = async (assetId: string | null) => {
    if (disabled) return;
    await activateTrainingAsset(engine, assetId);
  };

  const isActiveAsset = (asset: TrainingAsset) =>
    (active?.kind === 'trained' || active?.kind === 'partial') && active.asset_id === asset.id;

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={closeWeightModal} onClick={closeWeightModal}>
      <div
        className="params-modal weight-modal"
        role="dialog"
        aria-modal="true"
        aria-label="训练权重"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><Layers size={18} /></span>
          <b>训练权重</b>
          <button className="cs-iconbtn" aria-label="关闭" onClick={closeWeightModal}>
            <X size={18} />
          </button>
        </div>
        <div className="weight-modal-top">
          <div className="weight-current">
            <span>{modelName ? `${label} · ${modelName}` : label}</span>
            <b>{activeText(active) || '原始权重'}</b>
          </div>
        </div>
        <div className="params-modal-body no-chain weight-modal-body">
          <button
            className={`weight-row ${active?.kind === 'base' ? 'active' : ''} ${disabled ? 'locked' : ''}`}
            disabled={disabled}
            onClick={() => void pick(null)}
          >
            <span className="weight-row-main">
              <span className="weight-row-title">
                <b>原始权重</b>
                {active?.kind === 'base' && <span className="weight-row-tag">使用中</span>}
              </span>
              <span className="weight-row-sub">{baseNote}</span>
            </span>
            {switchingThis
              ? <Loader2 size={18} className="spin" />
              : active?.kind === 'base' ? <Check size={18} /> : <RotateCcw size={16} className="weight-row-restore" />}
          </button>

          {active?.kind === 'custom' && (
            <div className="weight-row active static">
              <span className="weight-row-main">
                <span className="weight-row-title">
                  <b>{active.name || '自定义权重'}</b>
                  <span className="weight-row-tag">使用中</span>
                </span>
                {active.detail && <span className="weight-row-sub">{active.detail}</span>}
              </span>
              <Check size={18} />
            </div>
          )}

          {assets.map((asset) => {
            const on = isActiveAsset(asset);
            const sub = assetSubtitle(asset, engine);
            const missing = (asset.missing || []).map((m) => TARGET_LABEL[m] || m).filter(Boolean);
            const locked = disabled || !asset.ready;
            return (
              <button
                key={asset.id}
                className={`weight-row ${on ? 'active' : ''} ${!asset.ready ? 'locked' : ''}`}
                disabled={locked}
                title={!asset.ready && missing.length ? `缺少 ${missing.join(' / ')}` : undefined}
                onClick={() => void pick(asset.id)}
              >
                <span className="weight-row-main">
                  <span className="weight-row-title">
                    <b>{asset.name || asset.id}</b>
                    {asset.partial && <span className="weight-row-tag warn">不完整</span>}
                    {on && <span className="weight-row-tag">使用中</span>}
                  </span>
                  <span className="weight-row-sub">
                    {sub}
                    {!asset.ready && missing.length > 0 && (
                      <>
                        {sub ? ' · ' : ''}
                        <span>缺少 {missing.join(' / ')}</span>
                      </>
                    )}
                  </span>
                </span>
                {switchingThis && !on
                  ? <Loader2 size={18} className="spin weight-row-spin" />
                  : on ? <Check size={18} /> : null}
              </button>
            );
          })}

          {assets.length === 0 && (
            <div className="weight-empty">当前模型暂无训练完成的权重</div>
          )}

          {engine === 'cosyvoice' && currentKey === 'llm.rl.pt' && (
            <div className="weight-note">RL 仅提供原始权重；Base 的训练权重请切换到 Base 基础版后使用</div>
          )}
          {ovLocked && (
            <div className="weight-note">OpenVINO 模式使用固定权重，无法切换训练权重</div>
          )}
          {!serverOnline && (
            <div className="weight-note">后端离线，无法切换训练权重</div>
          )}
          {errorText && (
            <div className="weight-error" role="alert">
              <AlertTriangle size={14} />
              <span>{errorText}</span>
            </div>
          )}
        </div>
      </div>
    </ModalMask>
  );
}
