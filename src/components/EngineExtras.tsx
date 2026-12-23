import { useEffect, useState } from 'react';
import type { LocalEngineInfo } from '../types';

type ExtrasProps = {
  engineId: string;
  info?: LocalEngineInfo;
  installed: boolean;
  saving: boolean;
  apply: (patch: Record<string, string>) => void;
};

function pick(kind: 'dir' | 'file', title: string, start?: string): Promise<string | null> {
  const b = typeof window !== 'undefined' ? window.studio?.engines : undefined;
  if (!b) return Promise.resolve(null);
  return b.pickPath(kind, title, start).then((r) => (r.picked && r.path ? r.path : null));
}

function baseName(p: string): string {
  if (!p) return '';
  const parts = p.replace(/\\/g, '/').split('/');
  return parts[parts.length - 1] || p;
}

function GsvExtras({ info, saving, apply }: ExtrasProps) {
  const [gpt, setGpt] = useState('');
  const [sovits, setSovits] = useState('');

  useEffect(() => {
    setGpt(info?.weights?.gpt || '');
    setSovits(info?.weights?.sovits || '');
  }, [info?.weights?.gpt, info?.weights?.sovits]);

  const chooseWeight = async (kind: 'gpt_weights' | 'sovits_weights', title: string) => {
    const p = await pick('file', title, info?.paths?.dir);
    if (!p) return;
    if (kind === 'gpt_weights') setGpt(p); else setSovits(p);
    apply({ [kind]: p });
  };
  const clearWeight = (kind: 'gpt_weights' | 'sovits_weights') => {
    if (kind === 'gpt_weights') setGpt(''); else setSovits('');
    apply({ [kind]: '' });
  };

  return (
    <div className="set-choice">
      <div className="set-sub">自定义权重</div>
      <div className="set-row">
        <div className="set-row-txt">
          <b>GPT 权重</b>
          <span title={gpt}>{gpt ? baseName(gpt) : '默认权重'}</span>
        </div>
        <div className="set-row-ctl">
          <button className="cs-ghost sm" disabled={saving} onClick={() => void chooseWeight('gpt_weights', '选择 GPT 权重')}>选择</button>
          {gpt && <button className="cs-ghost sm" disabled={saving} onClick={() => clearWeight('gpt_weights')}>清除</button>}
        </div>
      </div>
      <div className="set-row">
        <div className="set-row-txt">
          <b>SoVITS 权重（含 V5 LoRA）</b>
          <span title={sovits}>{sovits ? baseName(sovits) : '默认权重'}</span>
        </div>
        <div className="set-row-ctl">
          <button className="cs-ghost sm" disabled={saving} onClick={() => void chooseWeight('sovits_weights', '选择 SoVITS / LoRA 权重')}>选择</button>
          {sovits && <button className="cs-ghost sm" disabled={saving} onClick={() => clearWeight('sovits_weights')}>清除</button>}
        </div>
      </div>
    </div>
  );
}

function VoxExtras({ info, saving, apply }: ExtrasProps) {
  const [lora, setLora] = useState('');

  useEffect(() => {
    setLora(info?.weights?.lora || '');
  }, [info?.weights?.lora]);

  const choose = async () => {
    const p = await pick('dir', '选择 LoRA 权重目录', info?.paths?.dir);
    if (!p) return;
    setLora(p);
    apply({ lora_weights: p });
  };

  return (
    <div className="set-choice">
      <div className="set-sub">LoRA 权重</div>
      <div className="set-row">
        <div className="set-row-txt">
          <b>权重目录</b>
          <span title={lora}>{lora ? baseName(lora) : '默认权重'}</span>
        </div>
        <div className="set-row-ctl">
          <button className="cs-ghost sm" disabled={saving} onClick={() => void choose()}>选择</button>
          {lora && (
            <button
              className="cs-ghost sm"
              disabled={saving}
              onClick={() => { setLora(''); apply({ lora_weights: '' }); }}
            >
              清除
            </button>
          )}
        </div>
      </div>
      <div className="set-note">目录需包含 lora_config.json；全量微调未随引擎提供。</div>
    </div>
  );
}

export function EngineExtras(props: ExtrasProps) {
  if (props.engineId === 'gsv5') return <GsvExtras {...props} />;
  if (props.engineId === 'voxcpm') return <VoxExtras {...props} />;
  return null;
}
