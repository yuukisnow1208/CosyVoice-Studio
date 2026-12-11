import { useState } from 'react';
import { BookmarkPlus, Check, Trash2 } from 'lucide-react';
import { useStudio } from '../store';
import { CHIP_GROUPS, INSTRUCT_CHIPS } from '../types';
import type { TonePreset, TonePresetParams } from '../types';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';

/** What a preset has to match to count as "the one in use": the selected chips
 *  (order-insensitive), the free-form line, and every delivery knob. */
export function toneSig(chips: string[], custom: string, p: TonePresetParams): string {
  return [
    [...chips].sort().join(','),
    custom.trim(),
    p.speed, p.topK, p.flowSteps, p.maxRatio, p.minRatio, p.sentMinLen, p.textFrontend,
  ].join('|');
}

/**
 * The whole 语气 block — presets, grouped chips and the free-form line.
 * Rendered inside the standalone tone window on desktop and inside a modal
 * when the app runs in a plain browser.
 */
export function ToneEditor() {
  const {
    chips, toggleChip, setGroupChip, customInstruct, setCustomInstruct,
    synthParams, tonePresets, saveTonePreset, applyTonePreset, deleteTonePreset,
  } = useStudio();

  const [naming, setNaming] = useState(false);
  const [presetName, setPresetName] = useState('');

  const dialect = chips.find((c) => INSTRUCT_CHIPS.some((d) => d.label === c && d.group === 'd')) || '';
  const toneCount = chips.length + (customInstruct.trim() ? 1 : 0);

  const { seed: _seed, ...toneParams } = synthParams;
  const curSig = toneSig(chips, customInstruct, toneParams);
  const activePreset: TonePreset | undefined = tonePresets.find(
    (t) => toneSig(t.chips, t.customInstruct, t.params) === curSig,
  );

  const commitPreset = () => {
    if (!presetName.trim()) return;
    const saved = saveTonePreset(presetName);
    if (saved) { setNaming(false); setPresetName(''); }
  };

  return (
    <div className="tone-editor">
      <div className="synth-block-head tone-editor-head">
        <span>语气</span>
        <HelpTip
          label="语气：查看说明"
          text="语气会作为自然语言指令交给模型，同一组内只能选一个，跨组可以叠加。方言走下拉框（模型只训练过这些方言）。「自定义指令」可以再补一句自由描述。调好之后可以用「保存当前」存成命名预设，下次一键套用（预设会连同语速、推理步数等参数一起记住，随机种子除外）。"
        />
        {toneCount > 0 && <span className="synth-count">已选 {toneCount}</span>}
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
              placeholder="给这组语气起个名字，例如「深夜电台」"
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
              ariaLabel="语气预设"
              options={[
                { value: '', label: tonePresets.length ? '不套用预设' : '还没有保存的预设' },
                ...tonePresets.map((t) => ({ value: t.id, label: t.name })),
              ]}
              onChange={(v) => { if (v) applyTonePreset(v); }}
            />
            <button
              className="cs-ghost sm"
              onClick={() => { setPresetName(activePreset?.name || ''); setNaming(true); }}
              title={activePreset ? '以同名覆盖保存' : '保存当前语气与参数'}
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
    </div>
  );
}
