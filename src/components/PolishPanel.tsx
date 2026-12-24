// Task 9: 「AI 润色」 button + panel.
//
// The button lives in the text card head; the panel opens as a small modal
// over 合成 (same shell as 合成参数 / 对外服务) so long results never push the
// no-scroll composer out of its card. Everything that changes the script goes
// through the store's accept/discard/undo actions, so the stale-source rule and
// the undo snapshot live in one place (src/cloud/polish.ts + src/store.ts).
import { useEffect, useMemo, useState } from 'react';
import { Sparkles, Square, X } from 'lucide-react';
import { useStudio } from '../store';
import { polishDiff, segmentsForPreview } from '../cloud/polish';
import { getPolishProfile } from '../../electron/cloud/profiles';
import type { PolishDensity } from '../types';
import { POLISH_EXTRA_MAX } from '../../electron/cloud/contract';
import { Dropdown } from './Dropdown';
import { HelpTip } from './HelpTip';
import { ModalMask } from './ModalMask';
import { Switch } from './Switch';
import { useShallow } from 'zustand/react/shallow';

const DENSITY_OPTIONS: { value: PolishDensity; label: string }[] = [
  { value: 'light', label: '克制' },
  { value: 'medium', label: '适中' },
  { value: 'rich', label: '丰富' },
];

function cloudBridge() {
  return typeof window !== 'undefined' ? window.studio?.cloud : undefined;
}

export function PolishButton() {
  const {
    text, polish, cloud, polishOpen, openPolish, runPolish, cancelPolish, discardPolish,
  } = useStudio(useShallow((s) => ({ text: s.text, polish: s.polish, cloud: s.cloud, polishOpen: s.polishOpen, openPolish: s.openPolish, runPolish: s.runPolish, cancelPolish: s.cancelPolish, discardPolish: s.discardPolish })));
  const [armed, setArmed] = useState(false);
  const running = polish.status === 'running';
  const bridge = cloudBridge();
  const canUse = !!bridge;
  const disabled = !canUse || (!running && !text.trim());
  const title = !canUse
    ? '需要在桌面版中使用'
    : running
      ? '停止这次润色'
      : text.trim()
        ? undefined
        : '先输入要润色的文字';

  // the config may still be loading when the button is pressed: wait for it
  // instead of flashing the no-key form or skipping the automatic run
  useEffect(() => {
    if (!armed) return;
    if (!polishOpen) { setArmed(false); return; }
    if (!cloud) return;
    setArmed(false);
    if (cloud.secrets.deepseek.set) void runPolish();
  }, [armed, cloud, polishOpen, runPolish]);

  return (
    <button
      type="button"
      className="cs-tonal sm polish-btn"
      disabled={disabled}
      title={title}
      aria-label={running ? '停止 AI 润色' : 'AI 润色'}
      onClick={() => {
        if (running) {
          cancelPolish();
          return;
        }
        // a second press on the open panel closes it without starting a run
        if (polishOpen) {
          discardPolish();
          return;
        }
        openPolish();
        if (!cloud) {
          setArmed(true);
          return;
        }
        if (cloud.secrets.deepseek.set) void runPolish();
      }}
    >
      {running ? <><Square size={16} />停止</> : <><Sparkles size={16} />AI 润色</>}
    </button>
  );
}

export function PolishPanel() {
  const {
    text, polish, polishOpen, polishUndo, polishOpts, setPolishOpts,
    engine, localEngine, cloud, setCloudSecret, setView,
    runPolish, cancelPolish, acceptPolish, discardPolish, undoPolish,
  } = useStudio(useShallow((s) => ({ text: s.text, polish: s.polish, polishOpen: s.polishOpen, polishUndo: s.polishUndo, polishOpts: s.polishOpts, setPolishOpts: s.setPolishOpts, engine: s.engine, localEngine: s.localEngine, cloud: s.cloud, setCloudSecret: s.setCloudSecret, setView: s.setView, runPolish: s.runPolish, cancelPolish: s.cancelPolish, acceptPolish: s.acceptPolish, discardPolish: s.discardPolish, undoPolish: s.undoPolish })));

  const [secret, setSecret] = useState('');
  const [secretError, setSecretError] = useState('');
  const [applySuggestions, setApplySuggestions] = useState(true);
  const [now, setNow] = useState(() => Date.now());

  const result = polish.result;
  const diff = useMemo(() => result ? polishDiff(polish.source, result.text, polish.target, {
    localEngine: polish.localEngine,
    volcClosedSet: polish.closedSet,
    dictionary: polish.dictionary,
  }) : null, [result, polish.source, polish.target, polish.localEngine, polish.closedSet, polish.dictionary]);
  const selectionKey = result ? `${polish.reqId}:${polish.source}` : '';
  const [selection, setSelection] = useState<{ key: string; ids: string[] } | null>(null);
  const defaultIds = diff ? diff.items.filter((item) => !item.locked).map((item) => item.id) : [];
  const selectedIds = selection && selection.key === selectionKey ? selection.ids : defaultIds;
  const selectedKey = selectedIds.join(',');
  const effectiveDiff = useMemo(() => {
    if (!result) return null;
    return polishDiff(polish.source, result.text, polish.target, {
      localEngine: polish.localEngine,
      volcClosedSet: polish.closedSet,
      dictionary: polish.dictionary,
    }, selectedIds);
  }, [result, polish.source, polish.target, polish.localEngine, polish.closedSet, polish.dictionary, selectedKey]);
  const running = polish.status === 'running';
  const bridge = cloudBridge();
  const cloudLoaded = cloud !== null;
  const keySet = !!cloud?.secrets?.deepseek?.set;
  const canRetry = text.trim().length > 0;
  const visible = polishOpen || polishUndo !== null;
  const undoOnly = visible && !polishOpen && polishUndo !== null;

  const closeModal = () => {
    if (running) cancelPolish();
    else discardPolish();
  };

  // a fresh result always starts with its suggestions enabled
  useEffect(() => { setApplySuggestions(true); }, [result]);

  // one-second clock for 「AI 正在润色… n 秒」
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, [running, polish.startedAt]);

  // Esc closes the dialog (stopping a run); an open dropdown/help popup keeps
  // Esc for itself first
  const escClose = () => {
    if (document.querySelector('.cs-dd-pop, .cs-help-pop')) return;
    closeModal();
  };

  if (!visible) return null;

  // while a run is showing, its frozen model/profile wins; idle uses the live composer
  const profile = polish.status === 'idle'
    ? getPolishProfile(engine, localEngine)
    : getPolishProfile(polish.target, polish.localEngine);
  const short = profile.short;
  const preserveLabel = profile.preserveLabel === 'markup' ? '只加标记，不改措辞' : '只改标点，不改措辞';
  const densityLabel = profile.density === 'pause' ? '停顿密度' : '标记密度';
  const helpText = profile.markup
    ? `让 DeepSeek 按「${short}」的标记规则润色并插入标记；结果先预览，点「采用」才会写入文本，采用后还能撤销。需要先在「设置 → 云端服务」填写 DeepSeek API Key。`
    : profile.instruction === 'style'
      ? `让 DeepSeek 按「${short}」的朗读习惯调整标点与措辞，并给出风格建议；结果先预览，点「采用」才会写入文本，采用后还能撤销。需要先在「设置 → 云端服务」填写 DeepSeek API Key。`
      : `让 DeepSeek 按「${short}」的朗读习惯调整标点与停顿；结果先预览，点「采用」才会写入文本，采用后还能撤销。需要先在「设置 → 云端服务」填写 DeepSeek API Key。`;
  const hasSuggestions = !!result && (
    (profile.chips && result.chips.length > 0) ||
    (profile.instruction !== 'none' && result.instruction.trim().length > 0)
  );
  const suggestionTitle = profile.instruction === 'style' ? '建议风格' : '建议语气';
  const suggestionCheck = profile.instruction === 'style' ? '同时应用建议的风格' : '同时应用建议的语气';
  const seconds = Math.max(0, Math.floor((now - polish.startedAt) / 1000));
  const warnings: string[] = [];
  if (result) {
    if (result.wordsChanged && polish.preserveWords) {
      warnings.push('AI 改动了部分字词，请核对后再采用');
    }
    if (result.removedTags.length > 0) {
      warnings.push(`已移除 ${result.removedTags.length} 个该引擎不支持的标记`);
    }
    if (diff?.protectedTouched) {
      warnings.push('已锁定受保护内容，不应用对发音标注、SSML 或词典词条的改动');
    }
  }

  const toggleDiff = (id: string) => {
    const next = selectedIds.includes(id)
      ? selectedIds.filter((x) => x !== id)
      : [...selectedIds, id];
    setSelection({ key: selectionKey, ids: next });
  };

  const undoBar = polishUndo !== null && (
    <div className="polish-undo">
      <span>已采用 AI 润色</span>
      <button className="cs-text sm" onClick={undoPolish}>撤销</button>
    </div>
  );

  if (undoOnly) {
    return <div className="polish-panel polish-panel-undo">{undoBar}</div>;
  }

  return (
    <ModalMask className="ovl-mask dialog-ovl no-chain" onClose={escClose} onClick={closeModal}>
      <div
        className="polish-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI 润色"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="synth-card-head">
          <span className="synth-card-icon"><Sparkles size={18} /></span>
          <b>AI 润色</b>
          <HelpTip
            label="AI 润色：查看说明"
            text={helpText}
          />
          {running && (
            <button type="button" className="cs-ghost sm polish-stop" onClick={cancelPolish}>
              <Square size={16} />停止
            </button>
          )}
          <button
            type="button"
            className="cs-iconbtn"
            aria-label="关闭"
            title="关闭"
            onClick={closeModal}
          >
            <X size={18} />
          </button>
        </div>

        <div className="polish-modal-body no-chain">
          {undoBar}

          <div className="polish-opts">
            <div className="polish-opt">
              <Switch
                on={polishOpts.preserveWords}
                onChange={(v) => setPolishOpts({ preserveWords: v })}
                label={preserveLabel}
              />
              <span>{preserveLabel}</span>
            </div>
            {profile.density !== 'none' && (
              <div className="polish-opt">
                <span>{densityLabel}</span>
                <Dropdown
                  value={polishOpts.density}
                  ariaLabel={densityLabel}
                  options={DENSITY_OPTIONS}
                  onChange={(v) => setPolishOpts({ density: v as PolishDensity })}
                />
              </div>
            )}
            <input
              className="synth-input polish-extra"
              value={polishOpts.extra}
              maxLength={POLISH_EXTRA_MAX}
              placeholder="例如：结尾更激动一点"
              aria-label="补充要求"
              spellCheck={false}
              onChange={(e) => setPolishOpts({ extra: e.target.value })}
            />
          </div>

          <p className="polish-target">
            {profile.markup
              ? `按「${short}」能识别的标记润色`
              : `按「${short}」的朗读特点调整标点和措辞`}
          </p>
          {(profile.id === 'volc' || profile.id === 'ali') && (
            <p className="polish-target">
              该引擎没有逐字重读标记，AI 会用语气标签、标点和整体指令来表现强调
            </p>
          )}

          {!bridge && (
            <p className="polish-desktop-only">AI 润色需要在桌面版中使用。</p>
          )}

          {bridge && !cloudLoaded && (
            <p className="polish-loading" role="status">正在读取云端设置…</p>
          )}

          {bridge && cloudLoaded && !keySet && polish.status !== 'running' && (
            <div className="polish-nokey">
              <p>还没有填写 DeepSeek API Key，填写后就能使用 AI 润色。</p>
              <div className="polish-key-row">
                <input
                  className="synth-input polish-key"
                  type="password"
                  value={secret}
                  placeholder="DeepSeek API Key"
                  aria-label="DeepSeek API Key"
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(e) => {
                    setSecret(e.target.value);
                    if (secretError) setSecretError('');
                  }}
                />
                <button
                  className="cs-tonal sm"
                  disabled={!secret.trim()}
                  onClick={() => {
                    const value = secret.trim();
                    void (async () => {
                      const saved = await setCloudSecret('deepseek', value);
                      if (!saved.ok) {
                        // keep the draft so the user can correct a bad key
                        setSecretError(saved.message || 'API Key 保存失败，请检查后重试');
                        return;
                      }
                      setSecret('');
                      setSecretError('');
                      await runPolish();
                    })();
                  }}
                >
                  保存
                </button>
                <button className="cs-text sm" onClick={() => setView('settings')}>去设置</button>
              </div>
              {secretError && <p className="polish-key-error">{secretError}</p>}
            </div>
          )}

          {running && (
            <div className="polish-running" role="status" aria-live="polite">
              <div className="synth-prog-bar indet"><i /></div>
              <span>AI 正在润色… {seconds} 秒</span>
            </div>
          )}

          {!canRetry && (polish.status === 'error' || polish.status === 'done') && (
            <p className="polish-warn">先输入要润色的文字</p>
          )}

          {polish.status === 'error' && (
            <div className="polish-error" role="status" aria-live="polite">
              <span>{polish.error || '润色失败，请稍后再试'}</span>
              <button
                className="cs-ghost sm"
                disabled={!canRetry}
                title={canRetry ? undefined : '先输入要润色的文字'}
                onClick={() => void runPolish()}
              >
                重试
              </button>
            </div>
          )}

          {polish.status === 'done' && result && (
            <div className="polish-done" role="status" aria-live="polite">
              {diff && diff.items.length > 0 && (
                <div className="polish-diffs" role="group" aria-label="逐处改动">
                  <div className="polish-diff-head">
                    <span className="polish-sug-head">逐处改动</span>
                    <div className="polish-diff-tools">
                      <button
                        type="button"
                        className="cs-text sm"
                        onClick={() => setSelection({ key: selectionKey, ids: defaultIds })}
                      >
                        全选
                      </button>
                      <button
                        type="button"
                        className="cs-text sm"
                        onClick={() => setSelection({ key: selectionKey, ids: [] })}
                      >
                        全不选
                      </button>
                    </div>
                  </div>
                  <div className="polish-diff-list">
                    {diff.items.map((item) => (
                      <label
                        key={item.id}
                        className={`polish-diff-item${item.locked ? ' locked' : ''}`}
                        title={item.reason}
                      >
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(item.id)}
                          disabled={item.locked}
                          onChange={() => toggleDiff(item.id)}
                        />
                        <span className="polish-diff-kind">
                          {item.kind === 'replace' ? '替换' : item.kind === 'insert' ? '新增' : '删除'}
                        </span>
                        <span className="polish-diff-body">
                          {item.before && <del className="polish-diff-before">{item.before}</del>}
                          {item.after && <ins className="polish-diff-after">{item.after}</ins>}
                        </span>
                        {item.locked && <span className="polish-diff-lock">{item.reason || '受保护'}</span>}
                      </label>
                    ))}
                  </div>
                </div>
              )}
              <div className="polish-preview" role="document" aria-label="润色结果预览">
                {segmentsForPreview(effectiveDiff?.acceptedText ?? result.text, polish.target, polish.closedSet, polish.localEngine)
                  .map((seg, i) => (
                    seg.tag
                      ? <mark key={i} className={`polish-tag polish-tag-${seg.tag.kind}`} title={seg.tag.zh}>{seg.text}</mark>
                      : <span key={i}>{seg.text}</span>
                  ))}
              </div>

              {result.notes.length > 0 && (
                <ul className="polish-notes">
                  {result.notes.map((note, i) => <li key={i}>{note}</li>)}
                </ul>
              )}

              {hasSuggestions && (
                <div className="polish-sugs">
                  <span className="polish-sug-head">{suggestionTitle}</span>
                  {profile.chips && result.chips.length > 0 && (
                    <div className="polish-sug-chips">
                      {result.chips.map((chip) => <span className="chip on" key={chip}>{chip}</span>)}
                    </div>
                  )}
                  {profile.instruction !== 'none' && result.instruction.trim() && (
                    <p className="polish-instruction">{result.instruction}</p>
                  )}
                  <label className="polish-sug-check">
                    <input
                      type="checkbox"
                      checked={applySuggestions}
                      onChange={(e) => setApplySuggestions(e.target.checked)}
                    />
                    {suggestionCheck}
                  </label>
                </div>
              )}

              {warnings.length > 0 && (
                <div className="polish-warns">
                  {warnings.map((w) => <p className="polish-warn" key={w}>{w}</p>)}
                </div>
              )}

              <div className="polish-actions">
                <button className="cs-tonal sm" onClick={() => acceptPolish(applySuggestions, selectedIds)}>采用</button>
                <button
                  className="cs-ghost sm"
                  disabled={!canRetry}
                  title={canRetry ? undefined : '先输入要润色的文字'}
                  onClick={() => void runPolish()}
                >
                  重新润色
                </button>
                <button className="cs-text sm" onClick={discardPolish}>放弃</button>
              </div>
            </div>
          )}

          {polish.status !== 'done' && !running && (
            <div className="polish-actions">
              <button className="cs-text sm" onClick={discardPolish}>关闭</button>
            </div>
          )}
        </div>
      </div>
    </ModalMask>
  );
}
