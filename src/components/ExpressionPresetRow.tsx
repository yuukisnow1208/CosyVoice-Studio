import { useState } from 'react';
import { BookmarkPlus, Check, Trash2 } from 'lucide-react';
import { useStudio } from '../store';
import type { TonePreset } from '../types';
import {
  expressionMeta, liveExpressionSignature, normalizePresetEngine, presetSignature,
} from '../expression';
import { providerParamDefaults } from '../providers';
import { Dropdown } from './Dropdown';
import { useShallow } from 'zustand/react/shallow';

export function ExpressionPresetRow() {
  const {
    chips, customInstruct, synthParams, tonePresets,
    saveTonePreset, applyTonePreset, deleteTonePreset,
    localEngine, localParams,
  } = useStudio(useShallow((s) => ({ chips: s.chips, customInstruct: s.customInstruct, synthParams: s.synthParams, tonePresets: s.tonePresets, saveTonePreset: s.saveTonePreset, applyTonePreset: s.applyTonePreset, deleteTonePreset: s.deleteTonePreset, localEngine: s.localEngine, localParams: s.localParams })));

  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');

  const meta = expressionMeta(localEngine);
  const localValues = localParams[localEngine] || providerParamDefaults(localEngine);
  const presets = tonePresets.filter((t) => normalizePresetEngine(t.engine) === localEngine);

  const curSig = liveExpressionSignature(localEngine, {
    chips, customInstruct, synthParams, values: localValues,
  });
  const activePreset: TonePreset | undefined = presets.find((t) => presetSignature(t) === curSig);

  const commitPreset = () => {
    if (!presetName.trim()) return;
    const saved = saveTonePreset(presetName);
    if (saved) { setNaming(false); setPresetName(''); }
  };

  return (
    <div className="synth-chip-row synth-preset-row">
      <span className="synth-chip-label">预设</span>
      {naming ? (
        <div className="synth-preset-edit">
          <input
            className="synth-input"
            autoFocus
            value={presetName}
            maxLength={40}
            placeholder="给预设起个名字，例如「深夜电台」"
            aria-label="预设名称"
            spellCheck={false}
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitPreset();
              if (e.key === 'Escape') {
                e.stopPropagation();
                setNaming(false);
                setPresetName('');
              }
            }}
          />
          <button className="cs-tonal sm" disabled={!presetName.trim()} onClick={commitPreset}>
            <Check size={16} />保存
          </button>
          <button className="cs-ghost sm" onClick={() => { setNaming(false); setPresetName(''); }}>
            取消
          </button>
        </div>
      ) : (
        <div className="synth-preset-edit">
          <Dropdown
            value={activePreset?.id || ''}
            ariaLabel={meta.presetLabel}
            options={[
              { value: '', label: presets.length ? '不套用预设' : '还没有保存的预设' },
              ...presets.map((t) => ({ value: t.id, label: t.name })),
            ]}
            onChange={(v) => { if (v) applyTonePreset(v); }}
          />
          <button
            className="cs-ghost sm"
            onClick={() => { setPresetName(activePreset?.name || ''); setNaming(true); }}
            title={activePreset ? '以同名覆盖保存' : meta.saveHint}
          >
            <BookmarkPlus size={16} />保存当前
          </button>
          {activePreset && (
            <button
              className="cs-iconbtn sm"
              aria-label={`删除预设 ${activePreset.name}`}
              title="删除这个预设"
              onClick={() => deleteTonePreset(activePreset.id)}
            >
              <Trash2 size={16} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
