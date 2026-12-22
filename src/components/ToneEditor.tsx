import { useState } from 'react';
import { BookmarkPlus, Check, Trash2 } from 'lucide-react';
import { useStudio } from '../store';
import { CHIP_GROUPS, INSTRUCT_CHIPS } from '../types';
import type { TonePreset } from '../types';
import {
  expressionMeta, liveExpressionSignature, normalizePresetEngine, presetSignature,
} from '../expression';
import { DEFAULT_LOCAL_PROVIDER_ID, providerParamDefaults } from '../providers';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import { SchemaPanel } from './LocalEngineParams';

export { toneSig } from '../expression';

/**
 * One expression editor for every local engine: CosyVoice chips/instruct,
 * IndexTTS emotion vector/text/audio, VoxCPM mode/style, and GPT-SoVITS
 * sampling presets. Presets are filtered to the active engine.
 */
export function ToneEditor() {
  const {
    chips, toggleChip, setGroupChip, customInstruct, setCustomInstruct,
    synthParams, tonePresets, saveTonePreset, applyTonePreset, deleteTonePreset,
    localEngine, localParams,
  } = useStudio();

  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');

  const meta = expressionMeta(localEngine);
  const isBuiltin = localEngine === DEFAULT_LOCAL_PROVIDER_ID;
  const localValues = localParams[localEngine] || providerParamDefaults(localEngine);
  const presets = tonePresets.filter((t) => normalizePresetEngine(t.engine) === localEngine);

  const dialect = chips.find((c) => INSTRUCT_CHIPS.some((d) => d.label === c && d.group === 'd')) || '';
  const toneCount = chips.length + (customInstruct.trim() ? 1 : 0);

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
    <div className="tone-editor">
      <div className="synth-block-head tone-editor-head">
        <span>{meta.title}</span>
        {isBuiltin && (
          <HelpTip
            label="语气：查看说明"
            text="语气会作为自然语言指令交给模型，同一组内只能选一个，跨组可以叠加。方言走下拉框（模型只训练过这些方言）。「自定义指令」可以再补一句自由描述。调好之后可以用「保存当前」存成命名预设，下次一键套用（预设会连同语速、推理步数等参数一起记住，随机种子除外）。"
          />
        )}
        {isBuiltin && toneCount > 0 && <span className="synth-count">已选 {toneCount}</span>}
      </div>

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
                if (e.key === 'Escape') { setNaming(false); setPresetName(''); }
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

      {isBuiltin ? (
        <>
          {CHIP_GROUPS.map((g) => (
            <div className="synth-chip-row" key={g.id}>
              <span className="synth-chip-label">{g.label}</span>
              {g.kind === 'select' ? (
                <Dropdown
                  value={dialect}
                  ariaLabel="方言"
                  options={[
                    { value: '', label: '不指定' },
                    ...INSTRUCT_CHIPS.filter((c) => c.group === g.id).map((c) => ({ value: c.label, label: c.label })),
                  ]}
                  onChange={(v) => setGroupChip(g.id, v)}
                />
              ) : (
                <div className="synth-chips">
                  {INSTRUCT_CHIPS.filter((c) => c.group === g.id).map((c) => (
                    <button
                      key={c.label}
                      type="button"
                      className={`chip ${chips.includes(c.label) ? 'on' : ''}`}
                      aria-pressed={chips.includes(c.label)}
                      onClick={() => toggleChip(c.label, c.group)}
                    >
                      {c.label}
                      {c.free && <em className="chip-free">自由</em>}
                    </button>
                  ))}
                </div>
              )}
            </div>
          ))}

          <div className="synth-chip-row synth-free">
            <span className="synth-chip-label">自定义</span>
            <input
              className="synth-input"
              value={customInstruct}
              onChange={(e) => setCustomInstruct(e.target.value)}
              placeholder="例如：像在哄小孩一样温柔一点"
              aria-label="自定义指令"
              spellCheck={false}
            />
          </div>
        </>
      ) : (
        <>
          {meta.kind === 'reference' && <div className="synth-tone-empty">{meta.empty}</div>}
          <SchemaPanel engine={localEngine} keys={meta.fields} hideFooter />
        </>
      )}
    </div>
  );
}
