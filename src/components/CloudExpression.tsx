import { useState } from 'react';
import { useStudio } from '../store';
import { HelpTip } from './HelpTip';
import { tagsFor } from '../../electron/cloud/markup';
import type { TagDef } from '../../electron/cloud/contract';
import { ALI_VOICES } from '../cloud/catalog';
import { useShallow } from 'zustand/react/shallow';

/** Rows longer than this fold behind 更多. */
const TAG_PREVIEW = 16;

function TagRow({ label, defs, onInsert }: {
  label: string;
  defs: TagDef[];
  onInsert(tag: string): void;
}) {
  const [open, setOpen] = useState(false);
  if (defs.length === 0) return null;
  const visible = open ? defs : defs.slice(0, TAG_PREVIEW);
  const hidden = defs.length - TAG_PREVIEW;
  return (
    <div className="synth-chip-row cloud-tag-row">
      <span className="synth-chip-label">{label}</span>
      <div className="synth-tags cloud-tags">
        {visible.map((d) => (
          <button
            key={d.tag}
            type="button"
            className="synth-tag cloud-tag"
            title={d.tag}
            // 不让按钮抢焦点，光标留在文本域里
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsert(d.tag)}
          >
            {d.zh}
          </button>
        ))}
        {hidden > 0 && (
          <button
            type="button"
            className="cs-text sm cloud-more"
            aria-expanded={open}
            onClick={() => setOpen((v) => !v)}
          >
            {open ? '收起' : `更多 ${hidden}`}
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * 表达 — the cloud replacement for the local 语气 / 插入标记 blocks.
 *
 * A cloud engine takes one free-form instruction line plus a vocabulary of
 * inline tags. The tag buttons insert at the caret through the same callback
 * the local tag row uses, so the textarea keeps its caret and focus.
 */
export function CloudExpression({ onInsert }: { onInsert(tag: string): void }) {
  const { engine, volcParams, aliParams, setVolcParams, setAliParams } = useStudio(useShallow((s) => ({ engine: s.engine, volcParams: s.volcParams, aliParams: s.aliParams, setVolcParams: s.setVolcParams, setAliParams: s.setAliParams })));
  const isVolc = engine === 'volc';
  const isAli = engine === 'ali';
  const isMinimax = engine === 'minimax';
  const instruction = isVolc ? volcParams.instructions : isAli ? aliParams.instruction : '';
  const setInstruction = (v: string) => {
    if (isVolc) setVolcParams({ instructions: v });
    else if (isAli) setAliParams({ instruction: v });
  };
  const ssml = isVolc ? volcParams.ssml : isAli ? aliParams.ssml : false;
  const fidelityBoost = isVolc && volcParams.fidelityBoost;
  // R6: three catalog Ali voices support neither instruction nor SSML. Custom
  // ids (not in the catalog) keep everything enabled.
  const aliVoice = isAli ? ALI_VOICES.find((v) => v.id === aliParams.voice) : undefined;
  const instructEnabled = isAli ? !aliVoice || aliVoice.instruct !== false : isVolc;
  const inlineEnabled = !isVolc || volcParams.inlineTags !== false;
  const defs = tagsFor(engine, {
    volcClosedSet: fidelityBoost,
    inlineTags: isVolc ? inlineEnabled : undefined,
  });
  const control = defs.filter((d) => d.kind === 'control');
  const sound = defs.filter((d) => d.kind === 'sound');
  const allDefsCount = isVolc ? tagsFor(engine, { inlineTags: true }).length : defs.length;
  const tagsDisabled = ssml || !inlineEnabled;

  return (
    <div className="synth-block">
      <div className="synth-block-head">
        <span>表达</span>
        <HelpTip
          label="表达：查看说明"
          text="用一句话描述希望怎么读，例如语气、情绪、语速。下方标签会插入到文字的光标处；同一句里可以叠加多个标签。关闭「音质优先」或切换 SSML 会改变可用标签。"
        />
      </div>

      {isMinimax ? (
        <p className="cloud-note">MiniMax 不支持自由指令或内联标签，情绪与语种请在「合成参数」里选择。</p>
      ) : (
        <>
          <div className="synth-chip-row synth-free">
            <span className="synth-chip-label">指令</span>
            <input
              className="synth-input"
              value={instruction}
              maxLength={100}
              disabled={!instructEnabled}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="用温柔自然的语气，语速稍慢"
              aria-label="合成指令"
              spellCheck={false}
            />
          </div>
          {!instructEnabled && (
            <p className="cloud-note">该音色不支持语气指令</p>
          )}

          {tagsDisabled ? (
            <p className="cloud-note">
              {ssml
                ? 'SSML 模式下不支持内联标签，插入的标记会在合成前移除。'
                : '已关闭内联标签，插入的标记会在合成前移除。'}
            </p>
          ) : (
            <>
              <TagRow label="语气" defs={control} onInsert={onInsert} />
              <TagRow label="声音" defs={sound} onInsert={onInsert} />
              {fidelityBoost && (
                <p className="cloud-note">已开启音质优先：可用 {defs.length} 个标签。关闭后可用全部 {allDefsCount} 个</p>
              )}
            </>
          )}
        </>
      )}
    </div>
  );
}