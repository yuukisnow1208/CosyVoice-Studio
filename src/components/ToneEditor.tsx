import { useStudio } from '../store';
import { CHIP_GROUPS, INSTRUCT_CHIPS } from '../types';
import { expressionMeta } from '../expression';
import { DEFAULT_LOCAL_PROVIDER_ID } from '../providers';
import { Dropdown } from './Dropdown';
import { ExpressionPresetRow } from './ExpressionPresetRow';
import { HelpTip } from './HelpTip';
import { SchemaPanel } from './LocalEngineParams';
import { useShallow } from 'zustand/react/shallow';

export { toneSig } from '../expression';

/**
 * One expression editor for every local engine: CosyVoice chips/instruct,
 * IndexTTS emotion vector/text/audio, VoxCPM mode/style, and GPT-SoVITS
 * sampling presets. Presets are filtered to the active engine.
 */
export function ToneEditor() {
  const {
    chips, toggleChip, setGroupChip, customInstruct, setCustomInstruct,
    localEngine,
  } = useStudio(useShallow((s) => ({ chips: s.chips, toggleChip: s.toggleChip, setGroupChip: s.setGroupChip, customInstruct: s.customInstruct, setCustomInstruct: s.setCustomInstruct, localEngine: s.localEngine })));

  const meta = expressionMeta(localEngine);
  const isBuiltin = localEngine === DEFAULT_LOCAL_PROVIDER_ID;

  const dialect = chips.find((c) => INSTRUCT_CHIPS.some((d) => d.label === c && d.group === 'd')) || '';
  const toneCount = chips.length + (customInstruct.trim() ? 1 : 0);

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

      <ExpressionPresetRow />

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
